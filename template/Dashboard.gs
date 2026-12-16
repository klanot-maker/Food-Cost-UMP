// ============================================================
// KMP OPERATION DASHBOARD — Code.gs  (v4 — multi-sheet staff)
// ============================================================

function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  t.resetToken = (e && e.parameter && e.parameter.reset) ? e.parameter.reset : '';
  // Market facts are handed to the page before any data loads, so currency
  // labels are right on the first paint instead of after the first fetch.
  t.uiCfg = JSON.stringify(CFG_FOR_UI_());
  t.cur   = CFG_CURRENCY_();
  return t.evaluate()
    .setTitle(CFG_MARKET_() + ' Operations Dashboard')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ── SPREADSHEET IDs ──────────────────────────────────────────
// These now live in Config.gs — the one file each market edits.
// Read them through SS_FINANCIAL_(), SS_COMPLAINTS_(), SS_STAFF_()
// and GID_DOD_COMPLAINT_(), which are defined there.
//
// They are functions, not constants, on purpose: every .gs file shares
// one global space and the file load order is not guaranteed, so a
// constant here that read Config.gs could run before Config.gs existed.
// A function body only runs when called, by which time all files are up.

// ── LOADERS ──────────────────────────────────────────────────
// Three focused functions fired in parallel from the client.
// Each opens only the spreadsheet(s) it needs — no redundant opens.
// CacheService keeps each section fresh for 30 s.

// Bumped to v2: deliveries now come from DISTRICT DELIVERIES, so a payload
// cached under the old key holds the archive-only series and must be dropped
// rather than served for the rest of its five minutes.
var _CACHE_CAP   = 'ump_cap_v2';
var _CACHE_FIN   = 'ump_fin_v1';
var _CACHE_STAFF = 'ump_staff_v1';
// Bumped to v2: the ops payload now carries logistics cost fields, so any
// payload cached under the old key has the wrong shape and must be dropped.
var _CACHE_OPS   = 'ump_ops_v3';
var _CACHE_INV   = 'ump_loginv_v1';
var _CACHE_MP    = 'ump_manpower_v1';
// Bumped whenever the invoice reader changes. The page shows it next to its
// own copy, so a dashboard running an older deployment is obvious at a glance
// instead of looking like a bug in the data.
var KMP_BUILD    = '2026-11-05.dlv2';
var _CACHE_TTL   = 300; // seconds (5 min)

// A cache entry is capped at ~100 KB, and the page payloads outgrew that: the
// old code simply skipped caching anything larger, so the biggest phase — the
// one worth caching most — was rebuilt from the sheets on every single load.
// Long values are now split across numbered chunks, with the head written last
// so a half-written set can never be read back.
// Cache keys carry two markers, because a cached payload can go out of date two
// different ways and only one of them was being caught.
//
//   generation — bumped whenever the dashboard itself writes to a sheet.
//   source stamp — when each source spreadsheet was last modified.
//
// The generation covers edits made through the dashboard. The stamp covers
// edits typed straight into the sheet, which nothing here could previously
// notice: add a row to Financial cost and the page kept serving the payload it
// built before that row existed, for the life of the entry. Folding the
// modified time into the key means an edit produces a different key, so the
// stale entry is simply never looked up again.
var _GEN_KEY = 'ump_gen';
var _GEN_TTL = 21600;            // 6 h
var _stampMemo = {};             // per-execution, so Drive is asked once per file

function _gen_() {
  try {
    var c = CacheService.getScriptCache();
    var g = c.get(_GEN_KEY);
    if (!g) { g = '1'; c.put(_GEN_KEY, g, _GEN_TTL); }
    return g;
  } catch (e) { return '0'; }
}

function _bumpGen_() {
  try {
    var c = CacheService.getScriptCache();
    c.put(_GEN_KEY, String((parseInt(c.get(_GEN_KEY) || '1', 10) + 1)), _GEN_TTL);
  } catch (e) {}
}

// Minute resolution: enough to notice an edit, coarse enough that the key stays
// stable while someone is reading the page.
function _srcStamp_(ids) {
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    if (_stampMemo[id] === undefined) {
      try {
        _stampMemo[id] = String(Math.floor(DriveApp.getFileById(id).getLastUpdated().getTime() / 60000));
      } catch (e) { _stampMemo[id] = ''; }
    }
    if (!_stampMemo[id]) return '';        // could not read one — fall back
    out.push(_stampMemo[id]);
  }
  return out.join('.');
}

// Falls back to the bare key if Drive cannot be reached, so a Drive hiccup
// costs freshness, never correctness.
function _srcKey_(base, ids) {
  var st = _srcStamp_(ids);
  return base + '@' + _gen_() + (st ? '@' + st : '');
}

var _CACHE_CHUNK  = 90000;
var _CACHE_MAXCHU = 12;          // ≈1 MB ceiling; past that, don't cache

function _cacheGet_(key) {
  try {
    var c = CacheService.getScriptCache();
    var head = c.get(key);
    if (!head) return null;
    if (head.charAt(0) !== '#') return JSON.parse(head);
    var n = parseInt(head.substring(1), 10);
    var ids = [];
    for (var i = 0; i < n; i++) ids.push(key + '~' + i);
    var got = c.getAll(ids) || {};
    var s = '';
    for (var j = 0; j < n; j++) {
      var part = got[key + '~' + j];
      if (part === undefined || part === null) return null;  // expired mid-set
      s += part;
    }
    return JSON.parse(s);
  } catch(e) { return null; }
}

function _cachePut_(key, obj) {
  try {
    var c = CacheService.getScriptCache();
    var json = JSON.stringify(obj);
    if (json.length <= _CACHE_CHUNK) { c.put(key, json, _CACHE_TTL); return; }
    var n = Math.ceil(json.length / _CACHE_CHUNK);
    if (n > _CACHE_MAXCHU) return;
    var m = {};
    for (var i = 0; i < n; i++) m[key + '~' + i] = json.substr(i * _CACHE_CHUNK, _CACHE_CHUNK);
    c.putAll(m, _CACHE_TTL);
    c.put(key, '#' + n, _CACHE_TTL);   // head last
  } catch(e) {}
}

function _invalidateCache() {
  _bumpGen_();                    // every stamped key is now unreachable
  _stampMemo = {};
  try {
    var c = CacheService.getScriptCache();
    var keys = [_CACHE_CAP, _CACHE_FIN, _CACHE_STAFF, _CACHE_OPS, _CACHE_INV];
    var all = [];
    keys.forEach(function(k) {
      all.push(k);
      for (var i = 0; i < _CACHE_MAXCHU; i++) all.push(k + '~' + i);
    });
    c.removeAll(all);
  } catch(e) {}
}

// ── Phase 1: Capacity page (SS_COMPLAINTS only) ───────────────
// Typical time: 3–5 s on first call, <0.5 s on cache hit
function getCapacityPageData(force) {
  // force skips the cache: pressing Refresh must show sheet edits made
  // in the last few minutes, not whatever was cached before them.
  var _ck = _srcKey_(_CACHE_CAP, [SS_COMPLAINTS_()]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }

  var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
  var data = {
    capacity:    getCapacityData(ss),
    deliveries:  getDeliveriesData(ss),
    forecast:    getForecastData(ss),
    logistics:   getLogisticsData(ss),
    wowDistrict: getWowDistrictData(ss),
    districtDel: getDistrictDeliveriesData(ss),
    districtShifts: getDistrictShiftData(ss)
  };
  _cachePut_(_ck, data);
  return data;
}

// ── Phase 2: Financial + Complaints (SS_FINANCIAL + SS_COMPLAINTS) ──
function getFinancialComplaintsData(force) {
  // force skips the cache: pressing Refresh must show sheet edits made
  // in the last few minutes, not whatever was cached before them.
  var _ck = _srcKey_(_CACHE_FIN, [SS_FINANCIAL_(), SS_COMPLAINTS_()]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }

  var ssF = SpreadsheetApp.openById(SS_FINANCIAL_());
  var ssC = SpreadsheetApp.openById(SS_COMPLAINTS_());
  var data = {
    financial:  getFinancialData(ssF),
    complaints: getComplaintsData(ssC)
  };
  _cachePut_(_ck, data);
  return data;
}

// ── Phase 3: Staff (SS_STAFF only) ───────────────────────────
function getStaffPageData(force) {
  // force skips the cache: pressing Refresh must show sheet edits made
  // in the last few minutes, not whatever was cached before them.
  var _ck = _srcKey_(_CACHE_STAFF, [SS_STAFF_()]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }

  var ss = SpreadsheetApp.openById(SS_STAFF_());
  var data = {
    staff:        getStaffData(ss),
    staffSummary: getStaffSummaryData(ss)
  };
  _cachePut_(_ck, data);
  return data;
}

// ============================================================
// OUTSOURCED MANPOWER — agency staff cost
// ============================================================
// Read from each workbook's "Attendance" tab, deliberately NOT from its
// per-company "Cost Summary" tabs. Those are filtered by a From/To that the
// sheet's own users type into B4/B5, so what they report depends on who last
// opened them — at the time of writing Kitchen's OnTime tab sat on September
// and read zero while Dispatch's sat on November and read real figures. A
// dashboard built on them would have shown a stale filter as missing cost.
//
// Attendance carries one row per shift with Rate and Cost already frozen at
// the moment the shift was costed, which is what the agency invoices against.
// So there is no costing logic to reproduce here: the cost column is summed.

// 0-based, matching the Attendance header row:
//   Shift Date | Employee ID | Full Name | Company | Punch In | Punch Out |
//   Hours | OT | Short | Rate | Cost | Status | Role | Flags | Notes | ...
var _MP_COL = { date:0, empId:1, company:3, hours:6, ot:7, rate:9, cost:10, status:11 };

var _MP_MONTHS = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};

/** 'YYYY-MM-DD' from a real Date or from the sheet's "01-Oct-2026" text. */
function _mpDateStr_(v) {
  if (v instanceof Date && !isNaN(v)) {
    // Built by hand rather than with Utilities.formatDate. That and
    // Session.getScriptTimeZone() are both service calls, and this runs once
    // per shift — about 5,500 rows across the two workbooks, so around 11,000
    // service calls per load. It did not fail; it simply never came back, and
    // the page sat on "Loading manpower data…" indefinitely.
    //
    // getValues() has already resolved these to Dates in the script's own
    // timezone, so the local getters are the right ones and cost nothing.
    return v.getFullYear() + '-' + ('0' + (v.getMonth() + 1)).slice(-2) +
           '-' + ('0' + v.getDate()).slice(-2);
  }
  var s = String(v || '').trim();
  if (!s) return '';
  var m = s.match(/^(\d{1,2})[-\/\s]([A-Za-z]{3})[A-Za-z]*[-\/\s](\d{4})$/);
  if (m) {
    var mo = _MP_MONTHS[m[2].toLowerCase()];
    if (mo === undefined) return '';
    return m[3] + '-' + ('0' + (mo + 1)).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);          // already ISO
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}

/** Numbers arrive as numbers, or as text with thousands separators. */
function _mpNum_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  var n = parseFloat(String(v == null ? '' : v).replace(/,/g, ''));
  return isFinite(n) ? n : 0;
}

/**
 * One workbook's Attendance tab, aggregated to one row per day per company.
 * Per-shift rows would be tens of thousands across both books; the page only
 * ever draws days and suppliers, so the rows are folded here rather than
 * shipped to the browser and folded there.
 */
function _mpReadBook_(id, area) {
  if (!id) return { rows: [], companies: [], skipped: 'not configured' };

  var ss, sh;
  try {
    ss = SpreadsheetApp.openById(id);
    sh = ss.getSheetByName('Attendance');
  } catch (e) {
    return { rows: [], companies: [], error: 'cannot open the ' + area +
             ' manpower workbook: ' + e.message };
  }
  if (!sh) {
    return { rows: [], companies: [], error: 'no tab called "Attendance" in the ' +
             area + ' manpower workbook' };
  }

  // Only as far as Status (column L). getDataRange() would also drag back
  // Role, Flags, Notes, Record ID and Last Updated — five more columns across
  // thousands of rows, none of which this reads.
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return { rows: [], companies: [] };
  var all = sh.getRange(1, 1, lastRow, Math.min(12, sh.getLastColumn())).getValues();
  if (all.length < 2) return { rows: [], companies: [] };

  var buckets = {}, seen = {}, companies = {};
  for (var r = 1; r < all.length; r++) {
    var row = all[r];
    var ds  = _mpDateStr_(row[_MP_COL.date]);
    if (!ds) continue;
    var company = String(row[_MP_COL.company] || '').trim();
    if (!company) continue;

    companies[company] = 1;
    var key = ds + '|' + company;
    if (!buckets[key]) {
      buckets[key] = { ds: ds, company: company, staff: 0, shifts: 0,
                       hours: 0, ot: 0, cost: 0, attention: 0 };
      seen[key] = {};
    }
    var b = buckets[key];
    b.shifts++;
    b.hours += _mpNum_(row[_MP_COL.hours]);
    b.ot    += _mpNum_(row[_MP_COL.ot]);
    b.cost  += _mpNum_(row[_MP_COL.cost]);

    // One person working a double shift is one head, two shifts. Counting
    // rows would quietly inflate headcount on exactly the busy days.
    var emp = String(row[_MP_COL.empId] || '').trim();
    if (emp && !seen[key][emp]) { seen[key][emp] = 1; b.staff++; }

    // Anything not COMPLETE is a punch nobody has finished: its hours, and so
    // its cost, are provisional. Counted and surfaced rather than dropped,
    // because a day that is half unresolved should not read as a cheap day.
    var st = String(row[_MP_COL.status] || '').trim().toUpperCase();
    if (st && st !== 'COMPLETE') b.attention++;
  }

  var rows = Object.keys(buckets).map(function(k) { return buckets[k]; });
  rows.sort(function(a, b) {
    return a.ds === b.ds ? (a.company < b.company ? -1 : 1) : (a.ds < b.ds ? -1 : 1);
  });
  // Taken from the data, not from a fixed list. The workbooks carry a tab per
  // agency including ones with no punches yet, and a hardcoded list would show
  // those as a permanent zero row.
  return { rows: rows, companies: Object.keys(companies).sort(),
           rates: _mpRates_(ss) };
}

/**
 * The Settings tab's company list — the rate each agency charges TODAY, and
 * whether it is still in use. Nothing is costed from this: every shift already
 * carries the rate it was costed at. It is here so the supplier table can show
 * the current rate beside the spend.
 */
function _mpRates_(ss) {
  var out = {};
  var sh = ss.getSheetByName('Settings');
  if (!sh) return out;
  var last = sh.getLastRow();
  if (last < 13) return out;                 // row 12 is the header

  var rows = sh.getRange(13, 1, last - 12, 6).getValues();
  rows.forEach(function(r) {
    var name = String(r[0] || '').trim();
    if (!name) return;
    var m = _mpNum_(r[4]), f = _mpNum_(r[5]);
    out[name] = {
      active: String(r[2] || '').trim().toLowerCase() !== 'no',
      // The sheet's own note: filling in Male and Female rates "makes Hourly
      // Rate unused for that company". SMS charges 11.00 and 12.00 while its
      // Hourly Rate cell still reads 10.50, so showing that would be wrong.
      rate:  (m > 0 || f > 0) ? 0 : _mpNum_(r[3]),
      rateM: m,
      rateF: f
    };
  });
  return out;
}

// ============================================================
// MONTHLY DELIVERY SUMMARY
// ============================================================
// Months run across the columns and the metrics down column A, so this reads
// the other way round from every other sheet here. Rows are found by their
// label, as everywhere else, because the block has blank spacer rows in it
// and a section heading partway down.

/** The metric rows, by the label in column A (trimmed, case-insensitive). */
var _DS_ROWS = {
  'total delivery':      'delivery',
  'total meals':         'meals',
  'total staff on duty': 'staffOnDuty',
  'dpd avg':             'dpdAvg',
  'staff avg':           'staffAvg',
  'del per staff':       'delPerStaff',
  'average meal / delivery': 'mealPerDelivery',
  'average meal / staff':    'mealPerStaff'
};
// "Total Staff (K+S=D) + Ave. Outsource Staff" is matched on its opening
// words: the rest of that label is the kind of thing that gets reworded.
var _DS_STAFF_RE = /^total staff\s*\(/;

var _DS_MONTHS = ['january','february','march','april','may','june','july',
                  'august','september','october','november','december'];

/**
 * A cell's number, or null where there is nothing to show.
 *
 * A spreadsheet error is not zero. December's row reads #DIV/0! because the
 * month has not happened, and safeNum would turn that into 0 — a tile saying
 * the average meal per delivery is 0.00 rather than that there is no figure.
 */
function _dsNum_(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && v.charAt(0) === '#') return null;   // #DIV/0!, #REF!, #N/A
  if (typeof v === 'number') return isFinite(v) ? v : null;
  var n = safeNum(v);
  return (n === 0 && !/\d/.test(String(v))) ? null : n;
}

/** Collapse a label for matching: trim, lowercase, single-space. */
function _dsKey_(v) {
  return String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * A month header, with its year where the cell carries one.
 *
 * Both "January" and "January 2026" are months. The tab was written the first
 * way and has since been rewritten the second, which is the better of the two
 * — a header that says which year it means needs nothing else to disambiguate
 * it, and lets 2026 and 2027 sit side by side as they now do.
 */
function _dsMonth_(v) {
  // A header typed as "November 2026" is usually STORED as a date: Sheets
  // parses it on entry and only the display is a month name. getValues()
  // hands back a Date, whose string form is "Sun Nov 01 2026 00:00:00 GMT…"
  // and matches no month at all — which is why a tab full of perfectly good
  // headers reported having none.
  if (v instanceof Date && !isNaN(v)) {
    return { mi: v.getMonth(), year: String(v.getFullYear()) };
  }
  var m = _dsKey_(v).match(/^([a-z]{3,})[\s\-\/]*(20\d\d)?$/);
  if (!m) return null;
  var mi = _DS_MONTHS.indexOf(m[1]);
  if (mi < 0) {                       // "Nov" as readily as "November"
    for (var i = 0; i < 12; i++) {
      if (_DS_MONTHS[i].indexOf(m[1]) === 0) { mi = i; break; }
    }
  }
  return mi < 0 ? null : { mi: mi, year: m[2] || null };
}

function _dsReadSummary_(id) {
  if (!id) return { configured: false, months: {} };

  var ss, sh;
  try {
    ss = SpreadsheetApp.openById(id);
    sh = ss.getSheetByName('Monthly Delivery Summary');
  } catch (e) {
    return { configured: true, months: {},
             error: 'cannot open the delivery summary workbook: ' + e.message };
  }
  if (!sh) {
    return { configured: true, months: {},
             error: 'no tab called "Monthly Delivery Summary" in the delivery summary workbook' };
  }

  var all = sh.getDataRange().getValues();
  if (!all.length) return { configured: true, months: {} };

  // The year is not in the month headers. A "Year" row wins if there is one,
  // so a workbook can hold more than one year side by side; otherwise it comes
  // from the workbook's name ("2026 Delivery Summary"), which is how the sheet
  // stands today and needs nothing changed to work.
  var nameYear = (String(ss.getName()).match(/\b(20\d\d)\b/) || [])[1];
  var yearRow = null;
  for (var r = 0; r < all.length; r++) {
    if (_dsKey_(all[r][0]) === 'year') { yearRow = all[r]; break; }
  }

  // Month columns, from whichever row carries the month names.
  var cols = [], headerRow = -1;
  for (var hr = 0; hr < all.length && headerRow < 0; hr++) {
    for (var c = 1; c < all[hr].length; c++) {
      if (_dsMonth_(all[hr][c])) { headerRow = hr; break; }
    }
  }
  if (headerRow < 0) {
    // Say what was actually there. "No month names found" in a tab that
    // plainly has them sends you looking at the sheet rather than at how the
    // cells are stored, which is where the answer was.
    var saw = (all[0] || []).slice(0, 5).map(function(v) {
      if (v instanceof Date) return 'a date';
      var s = String(v === null || v === undefined ? '' : v);
      return s ? '"' + s.substring(0, 20) + '"' : 'blank';
    }).join(', ');
    return { configured: true, months: {},
             error: 'no row of month names found in "Monthly Delivery Summary" — row 1 begins: ' + saw };
  }
  var sawHeaderYear = false;
  for (var c2 = 1; c2 < all[headerRow].length; c2++) {
    var info = _dsMonth_(all[headerRow][c2]);
    if (!info) continue;
    // The header's own year first, then a Year row, then the workbook's name.
    // Nearest to the figure wins: a header saying "January 2027" means that
    // even in a workbook still called "2026 Delivery Summary".
    var yr = info.year;
    if (yr) sawHeaderYear = true;
    if (!yr && yearRow) {
      yr = (String(_dsNum_(yearRow[c2]) || '').match(/^(20\d\d)$/) || [])[1];
    }
    yr = yr || nameYear;
    if (!yr) continue;                      // no year to file it under
    cols.push({ col: c2, ym: yr + '-' + ('0' + (info.mi + 1)).slice(-2) });
  }

  var months = {};
  cols.forEach(function(mc) { months[mc.ym] = { ym: mc.ym }; });

  for (var r2 = 0; r2 < all.length; r2++) {
    var k = _dsKey_(all[r2][0]);
    var field = _DS_ROWS[k] || (_DS_STAFF_RE.test(k) ? 'staff' : null);
    if (!field) continue;
    cols.forEach(function(mc) { months[mc.ym][field] = _dsNum_(all[r2][mc.col]); });
  }

  return { configured: true, months: months, sheetYear: nameYear || null,
           hasYearRow: !!yearRow, headerHasYear: sawHeaderYear };
}

function getManpowerData(force) {
  // Config.gs and Dashboard.gs are pasted separately and can end up out of
  // step. Without this, the older file shows up as
  // "ReferenceError: SS_MP_KITCHEN_ is not defined", which names a symbol
  // rather than the file to fix.
  if (typeof SS_MP_KITCHEN_ !== 'function' || typeof SS_MP_DISPATCH_ !== 'function') {
    return { configured: true, kitchen: null, dispatch: null,
             error: 'Config.gs is older than Dashboard.gs — it has no manpower settings yet. ' +
                    'Paste the current Config.gs, save, and deploy a new version.' };
  }
  var kId = SS_MP_KITCHEN_(), dId = SS_MP_DISPATCH_();
  // The delivery summary rides along in this payload because the same Month
  // dropdown drives both: one fetch, one spinner, and the two can never be
  // showing different months.
  var sId = (typeof SS_DELIVERY_SUMMARY_ === 'function') ? SS_DELIVERY_SUMMARY_() : '';
  if (!kId && !dId && !sId) {
    return { configured: false, kitchen: null, dispatch: null, summary: null };
  }

  var _ck = _srcKey_(_CACHE_MP, [kId, dId, sId]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }
  var data = {
    configured: true,
    kitchen:  kId ? _mpReadBook_(kId, 'kitchen')  : null,
    dispatch: dId ? _mpReadBook_(dId, 'dispatch') : null,
    summary:  _dsReadSummary_(sId)
  };
  _cachePut_(_ck, data);
  return data;
}

// ── Phase 4: Operation Overview (SS_COMPLAINTS + SS_STAFF) ───
function getOperationOverviewData(force) {
  // force skips the cache: pressing Refresh must show sheet edits made
  // in the last few minutes, not whatever was cached before them.
  var _ck = _srcKey_(_CACHE_OPS, [SS_COMPLAINTS_(), SS_STAFF_()]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }

  var ssC = SpreadsheetApp.openById(SS_COMPLAINTS_());
  var ssS = SpreadsheetApp.openById(SS_STAFF_());

  var deliveries = getDeliveriesData(ssC);
  var today      = new Date();

  function _ds(d) {
    return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());
  }
  var d1 = new Date(today); d1.setDate(d1.getDate() + 1);
  var d2 = new Date(today); d2.setDate(d2.getDate() + 2);
  var ds1 = _ds(d1), ds2 = _ds(d2), todayStr = _ds(today);

  var delivByDate = {};
  (deliveries.records || []).forEach(function(r) { delivByDate[r.dateStr] = r.actual; });

  // Current week capacity target
  var capData = getCapacityData(ssC);
  var todayD  = new Date(todayStr + 'T00:00:00');
  var MO_LC   = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  var yr      = today.getFullYear();
  function _parseWR(wr) {
    var s = String(wr || '').replace(/–/g, '-');
    var parts = s.split(/\s*-\s*/);
    if (parts.length < 2) return null;
    function _pd(p) {
      var m = p.trim().match(/([A-Za-z]{3})\s+(\d+)/);
      if (!m) return null;
      var mi = MO_LC[m[1].toLowerCase()]; if (mi === undefined) return null;
      return new Date(yr, mi, parseInt(m[2]));
    }
    var s0 = _pd(parts[0]), e0 = _pd(parts[parts.length-1]);
    if (!s0 || !e0) return null;
    if (e0 < s0) e0 = new Date(yr+1, e0.getMonth(), e0.getDate());
    return { start: s0, end: e0 };
  }
  var currentWeekTarget = 0, currentWeekLabel = '';
  (capData.weeklyRows || []).forEach(function(wr) {
    var rng = _parseWR(wr.week);
    if (rng && todayD >= rng.start && todayD <= rng.end) {
      currentWeekTarget = wr.target;
      currentWeekLabel  = wr.week;
    }
  });
  if (!currentWeekTarget && capData.weeklyRows && capData.weeklyRows.length > 0) {
    var last = capData.weeklyRows[capData.weeklyRows.length - 1];
    currentWeekTarget = last.target;
    currentWeekLabel  = last.week;
  }

  // Today's staff data per dept
  var staffToday = _getTodayStaffData(ssS, todayStr);

  // DOD Complaints — find today's or latest available row
  var dodData = getDodComplaintsData(ssC);
  var todayDod = null;
  (dodData.records || []).forEach(function(r) {
    if (r.dateStr === todayStr) todayDod = r;
  });
  if (!todayDod && dodData.records && dodData.records.length > 0) {
    var sorted = dodData.records.slice().sort(function(a, b) {
      return b.dateStr.localeCompare(a.dateStr);
    });
    todayDod = sorted[0];
  }

  var _logisticsData = getLogisticsStaffData(ssC) || {};

  var data = {
    todayDeliveries:    delivByDate[ds1] || 0,
    todayDate:          ds1,
    tomorrowDeliveries: delivByDate[ds2] || 0,
    tomorrowDate:       ds2,
    currentWeekTarget:  currentWeekTarget,
    currentWeekLabel:   currentWeekLabel,
    staffToday:         staffToday,
    dodComplaints:      todayDod || null,
    dodComplaintsDate:  todayDod ? (todayDod.dateStr || todayStr) : todayStr,
    dodAllRecords:      dodData.records || [],
    dodHeaders:         dodData.headers || [],
    logisticsRows:      _logisticsData.rows || [],
    logisticsMeta:      _logisticsData.meta || null
  };

  _cachePut_(_ck, data);
  return data;
}

// ════════════════════════════════════════════════════════════
// DOD COMPLAINTS — daily complaint data (DOD Complaint sheet)
// Same SS_COMPLAINTS workbook, gid=1747363719
// Layout: Col A=Date, B=FO, C=Quality, D=Health, E=Spilled, F=Cold, G=Dispatch, H=Logistics
// ════════════════════════════════════════════════════════════
function getDodComplaintsData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheets = ss.getSheets();
    var sheet  = null;
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].getSheetId() === GID_DOD_COMPLAINT_()) { sheet = sheets[i]; break; }
    }
    if (!sheet) sheet = ss.getSheetByName('DOD Complaint');
    if (!sheet) return { records: [], headers: [] };

    var all = sheet.getDataRange().getValues();
    if (all.length < 2) return { records: [], headers: [] };

    // Row 1 headers: Col A = Date, Cols D–K (indices 3–10) = complaint categories (D=Foreign Object, E=Quality, F=Health, G=Spilled Liquids, H=Cold Section, I=Dispatch, J=Logistic, K=Calo Cafe)
    var hdrRow = all[0];
    var catCols = []; // [{key, label, colIdx}]
    for (var c = 3; c <= 10 && c < hdrRow.length; c++) {
      var lbl = String(hdrRow[c] || '').trim();
      if (!lbl) continue;
      catCols.push({ key: 'c' + c, label: lbl, colIdx: c });
    }

    var records = [];
    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0];
      if (!dv) continue;
      var ds = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
      } else {
        var sv = String(dv).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(sv)) ds = sv.substring(0, 10);
      }
      if (!ds) continue;
      var row = { dateStr: ds, total: 0, cats: {} };
      catCols.forEach(function(cc) {
        var v = safeNum(all[r][cc.colIdx]);
        row.cats[cc.key] = v;
        row.total += v;
      });
      if (row.total === 0 && r > 1) continue;
      records.push(row);
    }
    return { records: records, headers: catCols.map(function(cc){ return { key: cc.key, label: cc.label }; }) };
  } catch(e) {
    return { error: e.message, records: [], headers: [] };
  }
}

// ════════════════════════════════════════════════════════════
// TODAY STAFF — reads most recent monthly sheet, finds today's row per dept
// ════════════════════════════════════════════════════════════
function _getTodayStaffData(ss, todayStr) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_STAFF_());
    var sheets   = ss.getSheets();
    var KEYWORDS = ['kitchen','steward','dispatch','office'];
    var MONTH_MAP = {january:0,february:1,march:2,april:3,may:4,june:5,july:6,august:7,
                     september:8,october:9,november:10,december:11};

    function parseSheetAsMonth(name) {
      var m = name.trim().match(/^([A-Za-z]+)\s*:\s*(\d{4})$/);
      if (!m) return null;
      var mi = MONTH_MAP[m[1].toLowerCase()];
      if (mi === undefined) return null;
      return { name: name, ts: new Date(parseInt(m[2]), mi, 1).getTime() };
    }
    function isDeptHdr(cA, cB) {
      if (cB !== '') return false;
      var a = cA.toLowerCase();
      for (var k = 0; k < KEYWORDS.length; k++) if (a.indexOf(KEYWORDS[k]) > -1) return true;
      return false;
    }

    // Find most recent month sheet
    var monthSheets = [];
    for (var si = 0; si < sheets.length; si++) {
      var info = parseSheetAsMonth(sheets[si].getName());
      if (info) monthSheets.push({ sheet: sheets[si], ts: info.ts });
    }
    if (!monthSheets.length) return { depts: [] };
    monthSheets.sort(function(a, b) { return b.ts - a.ts; });
    var sheet = monthSheets[0].sheet;
    var all   = sheet.getDataRange().getValues();

    // Build today's formatted date string to match fmtCellDate output
    var todayParts = todayStr.split('-');
    var todayDate  = new Date(parseInt(todayParts[0]), parseInt(todayParts[1])-1, parseInt(todayParts[2]));
    var todayFmt   = null;
    try {
      todayFmt = Utilities.formatDate(todayDate, Session.getScriptTimeZone(), 'd MMM EEE');
    } catch(e) {
      todayFmt = Utilities.formatDate(todayDate, 'Asia/Dubai', 'd MMM EEE');
    }

    var depts = [];
    var i = 0;
    while (i < all.length) {
      var cA = String(all[i][0] || '').trim();
      var cB = String(all[i][1] || '').trim();
      if (isDeptHdr(cA, cB)) {
        var deptName = cA;
        i += 2;
        var todayRow = null, lastRow = null;
        while (i < all.length) {
          var nA = String(all[i][0] || '').trim();
          var nB = String(all[i][1] || '').trim();
          if (isDeptHdr(nA, nB)) break;
          if (!nA && !nB) { i++; continue; }
          var ps = safeNum(all[i][1]);
          if (ps > 0) {
            var rawDate = all[i][0];
            var rowDateFmt = fmtCellDate(rawDate);
            var rowData = {
              date: rowDateFmt,
              ps:   ps,
              on:   safeNum(all[i][2]),
              off:  safeNum(all[i][3]),
              al:   safeNum(all[i][4]),
              sl:   safeNum(all[i][5]),
              sup:  safeNum(all[i][6]),
              tot:  safeNum(all[i][7])
            };
            lastRow = rowData;
            if (rowDateFmt === todayFmt) todayRow = rowData;
          }
          i++;
        }
        var row = todayRow || lastRow || { on:0, off:0, al:0, sl:0, sup:0, tot:0, ps:0, date:'—' };
        depts.push({ name: deptName, hasToday: !!todayRow, row: row });
      } else {
        i++;
      }
    }
    return { depts: depts, date: todayFmt || todayStr };
  } catch(e) {
    return { error: e.message, depts: [] };
  }
}

// ── Full refresh (kept for compatibility, uses same cached sections) ──
function getAllData() {
  var cap   = getCapacityPageData();
  var fin   = getFinancialComplaintsData();
  var staff = getStaffPageData();
  var ops   = getOperationOverviewData();
  return {
    financial:    fin.financial,
    complaints:   fin.complaints,
    staff:        staff.staff,
    staffSummary: staff.staffSummary,
    capacity:     cap.capacity,
    deliveries:   cap.deliveries,
    forecast:     cap.forecast,
    logistics:    cap.logistics,
    wowDistrict:  cap.wowDistrict,
    districtDel:  cap.districtDel,
    districtShifts: cap.districtShifts,
    opsOverview:  ops
  };
}

// ════════════════════════════════════════════════════════════
// FINANCIAL COST
// ════════════════════════════════════════════════════════════
function getFinancialData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_FINANCIAL_());
    var sheet = ss.getSheetByName('Financial cost') || ss.getSheets()[0];
    var all   = sheet.getDataRange().getValues();

    var hdr = all[0] || [];
    var monthCols = [];
    var MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    for (var c = 1; c < hdr.length; c++) {
      var raw = hdr[c];
      var label = null;
      if (raw instanceof Date && !isNaN(raw.getTime())) {
        label = MONTH_ABBR[raw.getMonth()] + ' ' + raw.getFullYear();
      } else {
        var h  = String(raw || '').trim();
        var mm = h.match(/^([A-Za-z]{3,})\s+(\d{2,4})$/);
        if (mm) {
          var mon = mm[1].substring(0, 3);
          var yr  = mm[2].length === 2 ? '20' + mm[2] : mm[2];
          label = mon + ' ' + yr;
        }
      }
      if (label) monthCols.push({ col: c, label: label });
    }

    function rowVals(r) {
      var row = all[r] || [], obj = {};
      monthCols.forEach(function(mc){ obj[mc.label] = safeNum(row[mc.col]); });
      return obj;
    }

    var wastage = [], other = [], kpis = {};
    var inWaste = false, inOther = false, wasteDone = false, otherDone = false;

    for (var r = 0; r < all.length; r++) {
      var lbl  = String(all[r][0] || '').trim();
      var lblL = lbl.toLowerCase();
      if (!lbl) continue;

      if (!wasteDone && lblL === 'wastages')         { inWaste = true;  inOther = false; continue; }
      // Guarded the same way as Wastages. The sheet carries a second block of
      // Other Food Cost rows further down under the same labels, and without
      // this it reopened the section and read them as more of the first block —
      // which, once duplicate names were being added together rather than
      // dropped, inflated every line in it.
      // A label beginning "Total" can never open a block. Without that,
      // "Total Other Food Cost" matches this line before it reaches the
      // closing one below — it contains "other food cost" — and so re-opens
      // the section it is supposed to end, sweeping every row beneath it into
      // Other. This sheet closes that block with "Total Wastage & Spoiled
      // Items", so it has not bitten; renaming that row would have been
      // enough, with nothing on screen to say why the figures had grown.
      if (!otherDone && !/^total\b/.test(lblL) && lblL.indexOf('other food cost') > -1) {
        inOther = true; inWaste = false; continue;
      }
      // A total closes whichever section is open, not just the one its wording
      // names. The sheet labels the Other Food Cost total "Total Wastage &
      // Spoiled Items" too, and closing only the wastage section left Other
      // open — so anything added below that row would have been swept into it.
      if (lblL.indexOf('total wastage') > -1)        { if (inOther) otherDone = true; inWaste = false; inOther = false; wasteDone = true; continue; }
      if (lblL.indexOf('total other') > -1)          { otherDone = true; inWaste = false; inOther = false; continue; }
      if (/^total\b/.test(lblL))                     { inWaste = false; inOther = false; continue; }
      if (lblL === 'category' || lblL === 'subtotal' || lblL === 'total') continue;

      if (!inWaste && !inOther) {
        if (lblL === 'monthly revenue')            { kpis.revenue    = rowVals(r); continue; }
        if (lblL === 'monthly deliveries')         { kpis.deliveries = rowVals(r); continue; }
        if (lblL === 'dpd')                        { kpis.dpd        = rowVals(r); continue; }
        if (lblL.indexOf('revenue') > -1 && (lblL.indexOf('usd') > -1 || lblL.indexOf('$') > -1)) {
          kpis.revenueUsd = rowVals(r); continue;
        }
        if ((lblL.indexOf('delivery') > -1 || lblL.indexOf('deliveries') > -1) &&
            (lblL.indexOf('growth') > -1 || lblL.indexOf('change') > -1 || lblL.indexOf('mom') > -1 || lblL.indexOf('%') > -1) &&
            lblL !== 'monthly deliveries') {
          kpis.deliveriesGrowth = rowVals(r); continue;
        }
        if (lblL.indexOf('food cost') > -1 && lblL.indexOf('other') === -1) {
          kpis.foodCostPct = rowVals(r); continue;
        }
      }

      if (inWaste) wastage.push({ cat: lbl, vals: rowVals(r) });
      else if (inOther) other.push({ cat: lbl, vals: rowVals(r) });
    }

    // A category listed twice used to keep the first row and throw the second's
    // money away, quietly undercounting the total. The same name is the same
    // line, so the two are added together instead. The '#' prefix keeps a
    // category called "constructor" from colliding with Object's own keys.
    function dedupe(arr) {
      var idx = {}, out = [];
      arr.forEach(function(item) {
        var k = '#' + item.cat;
        if (idx[k] === undefined) { idx[k] = out.length; out.push(item); return; }
        var into = out[idx[k]].vals;
        Object.keys(item.vals).forEach(function(m) { into[m] = (into[m] || 0) + item.vals[m]; });
      });
      return out;
    }
    wastage = dedupe(wastage);
    other   = dedupe(other);

    return {
      months:  monthCols.map(function(mc){ return mc.label; }),
      kpis:    kpis,
      wastage: wastage,
      other:   other
    };
  } catch(e) {
    return { error: e.message };
  }
}

// ════════════════════════════════════════════════════════════
// KMP COMPLAINTS
// Counts: DOD Complaint sheet — Col A=Date, D(3)=FO, E(4)=Quality, F(5)=Health, G(6)=Spilled, H(7)=Cold, I(8)=Dispatch, J(9)=Logistics, K(10)=Calo Cafe
// Rates:  MOM Complaints sheet — Col A=Month, N(13)=FO%, O(14)=Quality%, Q(16)=Spilled%, S(18)=Dispatch%, T(19)=Logistics%
// Targets: MOM Complaints row 1, same columns
// ════════════════════════════════════════════════════════════
function getComplaintsData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheets = ss.getSheets();

    // ── 1. Read MOM Complaints for targets (row 1) and per-month rates ──
    // Found by name. The UAE copy looks up a hardcoded tab id first; tab ids
    // are per-workbook, so in any other workbook that either finds nothing or,
    // worse, finds whatever tab happens to hold that id.
    var momSheet = ss.getSheetByName('MOM Complaints');

    var targets = { fo: 0.007, ql: 0.003, sl: 0.002, dp: 0.005, le: 0.008 };
    var momRates = {}; // "Month YYYY" => {foPct, qlPct, slPct, dpPct, lePct}

    if (momSheet) {
      var momAll = momSheet.getDataRange().getValues();
      // Row 0 (row 1 in sheet) = targets
      var tRow = momAll[0] || [];
      // Targets are decimal fractions (e.g. 0.00007 = 0.007%) — multiply by 100 for display
      var _t = function(i) { var v = parseFloat(tRow[i]); return isNaN(v) ? null : v * 100; };
      targets = {
        fo: _t(13) !== null ? _t(13) : 0.007,
        ql: _t(14) !== null ? _t(14) : 0.003,
        sl: _t(16) !== null ? _t(16) : 0.002,
        dp: _t(18) !== null ? _t(18) : 0.005,
        le: _t(19) !== null ? _t(19) : 0.008
      };
      // Rows 1+ = monthly data: col A = month label (Date or text)
      // N(13)=FO%, O(14)=Quality%, P(15)=Health%, Q(16)=Spilled%, R(17)=Cold%, S(18)=Dispatch%, T(19)=Logistics%
      // Values are decimal fractions (e.g. 0.000047 = 0.0047%)
      var MOM_MONTH_NAMES = ['January','February','March','April','May','June',
                             'July','August','September','October','November','December'];
      for (var mr = 1; mr < momAll.length; mr++) {
        var mRow = momAll[mr];
        var mv = mRow[0];
        if (!mv) continue;
        // Build "Month YYYY" key to match DOD bucket keys
        var mKey = null;
        if (mv instanceof Date && !isNaN(mv.getTime())) {
          mKey = MOM_MONTH_NAMES[mv.getMonth()] + ' ' + mv.getFullYear();
        } else {
          // Try to parse text like "May 2026", "Jun-26", "January 2026"
          var ms = String(mv).trim();
          var md = new Date(ms);
          if (!isNaN(md.getTime())) {
            mKey = MOM_MONTH_NAMES[md.getMonth()] + ' ' + md.getFullYear();
          } else {
            // Try "Mon-YY" format e.g. "Jun-26"
            var mtp = ms.match(/^([A-Za-z]+)[- ](\d{2,4})$/);
            if (mtp) {
              var tmpD = new Date(mtp[1] + ' 1 ' + (mtp[2].length===2?'20'+mtp[2]:mtp[2]));
              if (!isNaN(tmpD.getTime())) mKey = MOM_MONTH_NAMES[tmpD.getMonth()] + ' ' + tmpD.getFullYear();
            }
          }
        }
        if (!mKey) continue;
        var _safeP = function(row, i) { var v = parseFloat(row[i]); return isNaN(v) ? null : v; };
        momRates[mKey] = {
          foPct: _safeP(mRow, 13),
          qlPct: _safeP(mRow, 14),
          hrPct: _safeP(mRow, 15),
          slPct: _safeP(mRow, 16),
          csPct: _safeP(mRow, 17),
          dpPct: _safeP(mRow, 18),
          lePct: _safeP(mRow, 19)
        };
      }
    }

    // ── 2. Read DOD Complaint for daily counts ──
    var dodSheet = null;
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].getSheetId() === GID_DOD_COMPLAINT_()) { dodSheet = sheets[i]; break; }
    }
    if (!dodSheet) dodSheet = ss.getSheetByName('DOD Complaint');
    if (!dodSheet) return { months: [], targets: targets };

    var all = dodSheet.getDataRange().getValues();
    if (all.length < 2) return { months: [], targets: targets };

    var COL = { fo: 3, ql: 4, hr: 5, sl: 6, cs: 7, dp: 8, le: 9, cc: 10 };
    var MONTH_NAMES = ['January','February','March','April','May','June',
                       'July','August','September','October','November','December'];
    var buckets = {}, order = [];

    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0];
      if (!dv) continue;
      var dt = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        dt = dv;
      } else {
        var sv = String(dv).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(sv)) dt = new Date(sv);
      }
      if (!dt) continue;
      var key = MONTH_NAMES[dt.getMonth()] + ' ' + dt.getFullYear();
      if (!buckets[key]) {
        buckets[key] = { label: key, fo:0, ql:0, hr:0, sl:0, cs:0, dp:0, le:0, cc:0 };
        order.push(key);
      }
      var row = all[r];
      Object.keys(COL).forEach(function(k) { buckets[key][k] += safeNum(row[COL[k]]); });
    }

    // ── 3. Merge rates from MOM Complaints into each bucket ──
    var months = order.map(function(k) {
      var b = buckets[k];
      b.total = b.fo + b.ql + b.hr + b.sl + b.cs + b.dp + b.le + b.cc;
      var rates = momRates[k] || {};
      // Sheet stores decimal fractions; multiply by 100 to get % for display/comparison
      ['foPct','qlPct','hrPct','slPct','csPct','dpPct','lePct'].forEach(function(pk){
        b[pk] = (rates[pk] !== undefined && rates[pk] !== null) ? rates[pk] * 100 : null;
      });
      return b;
    });

    return { months: months, targets: targets };
  } catch(e) {
    return { error: e.message };
  }
}

// ════════════════════════════════════════════════════════════
// PRODUCTION STAFF — reads ALL "Month : YYYY" sheets
// Sheet format per month:
//   Dept header row (col A = dept name, col B empty)
//   Column headers row (skipped)
//   Daily data rows: A=date B=permStaff C=on D=off E=al F=sl G=sup H=tot I=dd J=del K=dps
// ════════════════════════════════════════════════════════════
function getStaffData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_STAFF_());
    var sheets = ss.getSheets();
    var KEYWORDS  = ['kitchen','steward','dispatch','office'];
    var MONTH_MAP = {january:0,february:1,march:2,april:3,may:4,june:5,july:6,august:7,
                     september:8,october:9,november:10,december:11};

    // Match sheet names like "June : 2026" or "May : 2026"
    function parseSheetAsMonth(name) {
      var m = name.trim().match(/^([A-Za-z]+)\s*:\s*(\d{4})$/);
      if (!m) return null;
      var mi = MONTH_MAP[m[1].toLowerCase()];
      if (mi === undefined) return null;
      return { name: name, ts: new Date(parseInt(m[2]), mi, 1).getTime(), year: parseInt(m[2]) };
    }

    function isDeptHdr(cA, cB) {
      if (cB !== '') return false;
      var a = cA.toLowerCase();
      for (var k = 0; k < KEYWORDS.length; k++) if (a.indexOf(KEYWORDS[k]) > -1) return true;
      return false;
    }

    var allSections = [];

    for (var si = 0; si < sheets.length; si++) {
      var sheet     = sheets[si];
      var sheetInfo = parseSheetAsMonth(sheet.getName());
      if (!sheetInfo) continue;

      var all = sheet.getDataRange().getValues();
      var i   = 0;

      while (i < all.length) {
        var cA = String(all[i][0] || '').trim();
        var cB = String(all[i][1] || '').trim();

        if (isDeptHdr(cA, cB)) {
          var deptName = cA;
          i += 2; // skip dept header + column headers row

          var rows = [];
          while (i < all.length) {
            var nA = String(all[i][0] || '').trim();
            var nB = String(all[i][1] || '').trim();
            if (isDeptHdr(nA, nB)) break;
            if (!nA && !nB) { i++; continue; }

            var ps = safeNum(all[i][1]);
            if (ps > 0) {
              var pdVal  = all[i][0];
              var dpsRaw = String(all[i][10] || '');
              rows.push({
                pd:   fmtCellDate(pdVal),
                pdTs: (pdVal instanceof Date && !isNaN(pdVal.getTime())) ? pdVal.getTime() : null,
                ps:   ps,
                on:   safeNum(all[i][2]),
                off:  safeNum(all[i][3]),
                al:   safeNum(all[i][4]),
                sl:   safeNum(all[i][5]),
                sup:  safeNum(all[i][6]),
                tot:  safeNum(all[i][7]),
                dd:   fmtCellDate(all[i][8]),
                del:  safeNum(all[i][9]),
                dps:  (dpsRaw.indexOf('#') > -1 || dpsRaw === '') ? 0 : safeNum(all[i][10])
              });
            }
            i++;
          }

          if (rows.length > 0) {
            var lr      = rows[rows.length - 1];
            var supArr  = rows.filter(function(r){ return r.sup > 0; }).map(function(r){ return r.sup; });
            var dpsArr  = rows.filter(function(r){ return r.dps > 0; }).map(function(r){ return r.dps; });
            var totalDel = rows.reduce(function(s, r){ return s + r.del; }, 0);
            allSections.push({
              name:       deptName,
              sheetName:  sheetInfo.name,
              sheetTs:    sheetInfo.ts,
              permStaff:  lr.ps,
              avgSup:     supArr.length ? Math.round(supArr.reduce(function(a,b){return a+b;},0)/supArr.length) : 0,
              totalDel:   totalDel,
              avgDps:     dpsArr.length ? Math.round(dpsArr.reduce(function(a,b){return a+b;},0)/dpsArr.length) : 0,
              daysLogged: rows.length,
              rows:       rows
            });
          }
        } else {
          i++;
        }
      }
    }

    // Sort newest sheet first; preserve dept order within same sheet
    allSections.sort(function(a, b) { return b.sheetTs - a.sheetTs; });
    return { sections: allSections };
  } catch(e) {
    return { error: e.message };
  }
}

// ════════════════════════════════════════════════════════════
// STAFF SUMMARY — reads "Month Summary" sheets
// Expects same dept-section format as daily sheets
// ════════════════════════════════════════════════════════════
function getStaffSummaryData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_STAFF_());
    var sheets = ss.getSheets();
    var MONTH_MAP = {january:0,february:1,march:2,april:3,may:4,june:5,july:6,august:7,
                     september:8,october:9,november:10,december:11};
    var KEYWORDS  = ['kitchen','steward','dispatch','office'];
    var curYear   = new Date().getFullYear();

    function isDeptHdr(cA, cB) {
      if (cB !== '') return false;
      var a = cA.toLowerCase();
      for (var k = 0; k < KEYWORDS.length; k++) if (a.indexOf(KEYWORDS[k]) > -1) return true;
      return false;
    }

    var results = [];

    for (var si = 0; si < sheets.length; si++) {
      var sheet = sheets[si];
      var name  = sheet.getName().trim();
      var m     = name.match(/^([A-Za-z]+)\s+Summary$/i);
      if (!m) continue;
      var mi = MONTH_MAP[m[1].toLowerCase()];
      if (mi === undefined) continue;

      var all      = sheet.getDataRange().getValues();
      var sections = [];
      var i        = 0;

      while (i < all.length) {
        var cA = String(all[i][0] || '').trim();
        var cB = String(all[i][1] || '').trim();
        if (isDeptHdr(cA, cB)) {
          var deptName = cA;
          i += 2;
          var rows = [];
          while (i < all.length) {
            var nA = String(all[i][0] || '').trim();
            var nB = String(all[i][1] || '').trim();
            if (isDeptHdr(nA, nB)) break;
            if (!nA && !nB) { i++; continue; }
            var ps = safeNum(all[i][1]);
            if (ps > 0) rows.push({ ps: ps, sup: safeNum(all[i][6]), tot: safeNum(all[i][7]), del: safeNum(all[i][9]), dps: safeNum(all[i][10]) });
            i++;
          }
          if (rows.length > 0) {
            var lr     = rows[rows.length - 1];
            var supArr = rows.filter(function(r){ return r.sup > 0; }).map(function(r){ return r.sup; });
            var dpsArr = rows.filter(function(r){ return r.dps > 0; }).map(function(r){ return r.dps; });
            sections.push({
              name:      deptName,
              permStaff: lr.ps,
              avgSup:    supArr.length ? Math.round(supArr.reduce(function(a,b){return a+b;},0)/supArr.length) : 0,
              totalDel:  rows.reduce(function(s,r){return s+r.del;},0),
              avgDps:    dpsArr.length ? Math.round(dpsArr.reduce(function(a,b){return a+b;},0)/dpsArr.length) : 0
            });
          }
        } else {
          i++;
        }
      }

      if (sections.length > 0) {
        results.push({
          label:    m[1] + ' ' + curYear,
          ts:       new Date(curYear, mi, 1).getTime(),
          sections: sections
        });
      }
    }

    results.sort(function(a, b){ return b.ts - a.ts; });
    return { months: results };
  } catch(e) {
    return { error: e.message };
  }
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — Complaints
// ════════════════════════════════════════════════════════════
function updateComplaintsValue(monthLabel, field, value) {
  try {
    var ss     = SpreadsheetApp.openById(SS_COMPLAINTS_());
    // By name only, and no falling back to the first tab in the workbook.
    // This function WRITES. Reading the wrong tab shows a wrong number;
    // writing to the wrong tab puts one there permanently.
    var sheet = ss.getSheetByName('MOM Complaints');
    if (!sheet) throw new Error('No tab called "MOM Complaints" in the operations ' +
                                'workbook, so there is nowhere to save this. Nothing was changed.');

    var COL = { fo:2, ql:3, hr:4, sl:5, cs:6, dp:7, le:8 };
    var col = COL[field];
    if (!col) throw new Error('Unknown field: ' + field);

    var all = sheet.getDataRange().getValues();
    var targetRow = -1;
    for (var r = 0; r < all.length; r++) {
      if (fmtMonthLabel(all[r][0]) === monthLabel) { targetRow = r + 1; break; }
    }
    if (targetRow === -1) throw new Error('Month not found: ' + monthLabel);

    sheet.getRange(targetRow, col).setValue(Number(value));
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) {
    throw new Error('updateComplaintsValue: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — Production Staff (update existing row)
// sheetName: "June : 2026" (pass from client; falls back to old gid search)
// field: 'on'|'off'|'al'|'sl'|'sup'|'del'
// ════════════════════════════════════════════════════════════
function updateStaffValue(sheetName, deptName, dateStr, field, value) {
  try {
    var ss    = SpreadsheetApp.openById(SS_STAFF_());
    // The UAE copy falls back to a hardcoded tab id, then to any tab with
    // "June" in its name, then to the first tab in the workbook. Those are
    // three ways to write a staff figure into the wrong month in a workbook
    // whose tab names this market chose. The month is known at the point the
    // edit is made, so it is required.
    if (!sheetName) {
      throw new Error('updateStaffValue was not told which month tab to write to. ' +
                      'Nothing was changed.');
    }
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      throw new Error('No tab called "' + sheetName + '" in the staff workbook. ' +
                      'Nothing was changed.');
    }

    var COL = { on:3, off:4, al:5, sl:6, sup:7, del:10 };
    var col = COL[field];
    if (!col) throw new Error('Unknown field: ' + field);

    var all      = sheet.getDataRange().getValues();
    var KEYWORDS = ['kitchen','steward','dispatch','office'];
    var inDept   = false, targetRow = -1;

    for (var r = 0; r < all.length; r++) {
      var cellA = String(all[r][0] || '').trim();
      var cellB = String(all[r][1] || '').trim();
      var isDeptHdr = cellB === '' && (function(a){
        for (var k = 0; k < KEYWORDS.length; k++) {
          if (a.toLowerCase().indexOf(KEYWORDS[k]) > -1) return true;
        }
        return false;
      })(cellA);
      if (isDeptHdr) { inDept = (cellA === deptName); continue; }
      if (inDept && fmtCellDate(all[r][0]) === dateStr) { targetRow = r + 1; break; }
    }
    if (targetRow === -1) throw new Error('Row not found: ' + deptName + ' / ' + dateStr);

    sheet.getRange(targetRow, col).setValue(Number(value));
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) {
    throw new Error('updateStaffValue: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — Add new row to a department section
// sheetName: "June : 2026"
// deptName: e.g. "Kitchen Staff"
// rowData: { pd:'YYYY-MM-DD', dd:'YYYY-MM-DD', on, off, al, sl, sup, del }
// Server calculates ps, tot, dps automatically
// ════════════════════════════════════════════════════════════
function addStaffRow(sheetName, deptName, rowData) {
  try {
    var ss    = SpreadsheetApp.openById(SS_STAFF_());
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error('Sheet not found: ' + sheetName);

    var all      = sheet.getDataRange().getValues();
    var KEYWORDS = ['kitchen','steward','dispatch','office'];

    function isDeptHdr(cA, cB) {
      if (cB !== '') return false;
      var a = cA.toLowerCase();
      for (var k = 0; k < KEYWORDS.length; k++) if (a.indexOf(KEYWORDS[k]) > -1) return true;
      return false;
    }

    function parseISO(s) {
      if (!s) return null;
      var p = String(s).split('-');
      return p.length === 3 ? new Date(parseInt(p[0]), parseInt(p[1])-1, parseInt(p[2])) : null;
    }

    var on  = Number(rowData.on)  || 0;
    var off = Number(rowData.off) || 0;
    var al  = Number(rowData.al)  || 0;
    var sl  = Number(rowData.sl)  || 0;
    var sup = Number(rowData.sup) || 0;
    var del = Number(rowData.del) || 0;
    var ps  = on + off + al + sl;
    var tot = on + sup;
    var dps = (tot > 0 && del > 0) ? Math.round(del / tot) : 0;

    var pdDate      = parseISO(rowData.pd);
    var ddDate      = parseISO(rowData.dd);
    var pdFormatted = pdDate ? fmtCellDate(pdDate) : '';

    // Scan dept section: find existing row by date, track last data row for fallback insert
    var inDept = false, targetRow = -1, lastDataRow = -1;
    for (var r = 0; r < all.length; r++) {
      var cA = String(all[r][0] || '').trim();
      var cB = String(all[r][1] || '').trim();
      if (isDeptHdr(cA, cB)) {
        if (inDept) break;
        if (cA === deptName) inDept = true;
        continue;
      }
      if (inDept) {
        if (fmtCellDate(all[r][0]) === pdFormatted) targetRow = r + 1;
        if (all[r][0]) lastDataRow = r + 1;
      }
    }
    if (!inDept) throw new Error('Dept not found: ' + deptName);

    if (targetRow > 0) {
      // Row exists — update only INPUT columns; skip formula cols B(ps), H(tot), K(dps)
      sheet.getRange(targetRow, 3, 1, 5).setValues([[on, off, al, sl, sup]]); // C–G: on, off, al, sl, sup
      if (ddDate) sheet.getRange(targetRow, 9, 1, 1).setValue(ddDate);        // I: delivery date
      sheet.getRange(targetRow, 10, 1, 1).setValue(del);                       // J: total deliveries
    } else {
      // No matching date row — insert after last data row
      if (lastDataRow < 1) throw new Error('No data rows found for: ' + deptName);
      sheet.insertRowAfter(lastDataRow);
      sheet.getRange(lastDataRow + 1, 1, 1, 11).setValues([[
        pdDate, ps, on, off, al, sl, sup, tot, ddDate || '', del, dps
      ]]);
    }
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) {
    throw new Error('addStaffRow: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — Financial Cost
// ════════════════════════════════════════════════════════════
function updateFinancialValue(monthLabel, field, value) {
  try {
    var ss    = SpreadsheetApp.openById(SS_FINANCIAL_());
    var sheet = ss.getSheetByName('Financial cost') || ss.getSheets()[0];
    var all   = sheet.getDataRange().getValues();

    var hdr = all[0] || [];
    var targetCol = -1;
    var MA2 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    for (var c = 1; c < hdr.length; c++) {
      var raw2 = hdr[c];
      var lbl2 = null;
      if (raw2 instanceof Date && !isNaN(raw2.getTime())) {
        lbl2 = MA2[raw2.getMonth()] + ' ' + raw2.getFullYear();
      } else {
        var h  = String(raw2 || '').trim();
        var mm = h.match(/^([A-Za-z]{3,})\s+(\d{2,4})$/);
        if (mm) lbl2 = mm[1].substring(0,3) + ' ' + (mm[2].length===2?'20'+mm[2]:mm[2]);
      }
      if (lbl2 === monthLabel) { targetCol = c; break; }
    }
    if (targetCol === -1) throw new Error('Month column not found: ' + monthLabel);

    var fieldMap = { revenue: 'monthly revenue', deliveries: 'monthly deliveries', dpd: 'dpd' };
    var searchLbl = (fieldMap[field] || field).toLowerCase();
    var targetRow = -1;
    for (var r = 0; r < all.length; r++) {
      if (String(all[r][0] || '').trim().toLowerCase() === searchLbl) { targetRow = r; break; }
    }
    if (targetRow === -1) throw new Error('Row not found for field: ' + field);

    sheet.getRange(targetRow + 1, targetCol + 1).setValue(Number(value));
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) {
    throw new Error('updateFinancialValue failed: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// CAPACITY — reads CAPACITY sheet (SS_COMPLAINTS workbook)
// Row 1 = headers; data from Row 2.
// Cols A–G per row:
//   A = week range text (e.g. "Jun 1 – Jun 7")
//   B = target DPD
//   C = current average
//   D = gap to fill
//   E = cap fulfilled %
//   F = DPD WoW value
//   G = WoW %
// Lower in sheet: horizontal date/forecast pairs for daily chart
// ════════════════════════════════════════════════════════════
function getCapacityData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('CAPACITY');
    if (!sheet) return { error: 'CAPACITY sheet not found' };

    var all = sheet.getDataRange().getValues();
    var MONTH_ABBR = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};

    // ── Weekly summary rows (cols A–G, rows 2+) ──────────────
    var weeklyRows = [];
    for (var r = 1; r < all.length; r++) {
      var wkRaw = all[r][0];
      var wkStr = (wkRaw instanceof Date) ? '' : String(wkRaw || '').trim();
      // Detect a week-range string: contains a dash/em-dash between two date fragments
      if (!wkStr) continue;
      var hasRange = /[–\-]/.test(wkStr) && /[A-Za-z]/.test(wkStr);
      if (!hasRange) continue;
      var target     = safeNum(all[r][1]);
      var currentAvg = safeNum(all[r][2]);
      var gap        = safeNum(all[r][3]);
      var capPct     = safeNum(all[r][4]);
      var dpdWow     = safeNum(all[r][5]);
      var wowPct     = safeNum(all[r][6]);
      weeklyRows.push({ week: wkStr, target: target, currentAvg: currentAvg,
                        gap: gap, capPct: capPct, dpdWow: dpdWow, wowPct: wowPct });
    }

    // ── Daily forecast pairs (horizontal layout further in sheet) ──
    function parseCapDate(v) {
      if (v instanceof Date && !isNaN(v.getTime())) {
        return v.getFullYear()+'-'+pad2(v.getMonth()+1)+'-'+pad2(v.getDate());
      }
      var s = String(v||'').trim();
      var m = s.match(/([A-Za-z]{3})\s+(\d+)[,\s]+(\d{2,4})/);
      if (!m) return null;
      var mo = MONTH_ABBR[m[1].toLowerCase()];
      if (mo === undefined) return null;
      var yr = parseInt(m[3]); if (yr < 100) yr += 2000;
      return yr+'-'+pad2(mo+1)+'-'+pad2(parseInt(m[2]));
    }

    var byDate = {};
    for (var r2 = 0; r2 < all.length; r2++) {
      var row = all[r2];
      for (var c = 0; c + 1 < row.length; c += 2) {
        var ds = parseCapDate(row[c]);
        if (!ds) continue;
        var n = safeNum(row[c+1]);
        if (n > 0) byDate[ds] = n;
      }
    }

    var entries = Object.keys(byDate).sort().map(function(d) {
      return { dateStr: d, forecast: byDate[d] };
    });
    return { entries: entries, weeklyRows: weeklyRows };
  } catch(e) {
    return { error: e.message };
  }
}

// ════════════════════════════════════════════════════════════
// DELIVERIES — reads DELIVERIES sheet (actual daily deliveries)
// Layout: multiple column pairs segregated by month.
//   Col A = dates for Jan, Col B = deliveries for Jan
//   Col C = dates for Feb, Col D = deliveries for Feb  …etc.
// Row 1 may contain month/year header labels — skipped.
// ════════════════════════════════════════════════════════════
// Daily delivery figures.
//
// DELIVERIES is the maintained tab and the one that wins. Its layout is not
// obvious: year blocks are stacked VERTICALLY, each block twelve month
// column-pairs wide (even column a date, the next its count) and about
// thirty-two rows tall. UAE's blocks run 2022, 2023, 2024, 2025, 2026 down
// the sheet, so reading only the first rows shows 2022 and hides everything
// after it. The reader walks every row, which is why it finds all of them.
//
// DISTRICT DELIVERIES holds the same days broken out by emirate, with a
// Total column that is a =SUM() of them. It is read only to fill dates
// DELIVERIES does not carry. The two tabs do not always agree — for
// 1–3 Nov 2026 they differ by up to 400 — so which one wins has to be a
// decision rather than an accident, and DELIVERIES is what the operation
// maintains and what the Forecast page writes back to.
function getDeliveriesData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());

    var legacy   = _dlvFromLegacyTab_(ss);
    var district = _dlvFromDistrictTab_(ss);

    var byDate = {};
    // District first, so DELIVERIES overwrites it wherever both have the day.
    district.forEach(function(r) { byDate[r.dateStr] = r.actual; });
    legacy.forEach(function(r)   { byDate[r.dateStr] = r.actual; });

    var records = Object.keys(byDate).sort().map(function(ds) {
      return { dateStr: ds, actual: byDate[ds] };
    });

    return {
      records: records,
      // Counted so a market showing no deliveries can see which tab was
      // found, rather than guessing at an empty page.
      counts:  { deliveries: legacy.length, district: district.length,
                 filledFromDistrict: records.length - legacy.length }
    };
  } catch(e) {
    return { error: e.message, records: [] };
  }
}

/** 'YYYY-MM-DD' from a real date cell, an ISO string, or ordinary date text. */
function _dlvYmd_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return v.getFullYear()+'-'+pad2(v.getMonth()+1)+'-'+pad2(v.getDate());
  }
  // A bare number is refused: new Date(45928) is 1970, not a spreadsheet
  // serial, and one stray numeric cell in a date column would otherwise
  // invent a record nobody could trace.
  if (typeof v === 'number') return null;
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10);
  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());
  }
  return null;
}

/** Daily totals from DISTRICT DELIVERIES: column A the date, first 'Total'. */
function _dlvFromDistrictTab_(ss) {
  var sheet = ss.getSheetByName('DISTRICT DELIVERIES');
  if (!sheet) return [];
  var all = sheet.getDataRange().getValues();
  if (all.length < 2) return [];

  // The tab carries a second, monthly summary block further right with a
  // 'Total' header of its own, so only the FIRST one is the daily total.
  var hdr = (all[0] || []).map(function(h) { return String(h||'').trim().toLowerCase(); });
  var totalCol = -1;
  for (var c = 1; c < hdr.length; c++) {
    if (hdr[c] === 'total') { totalCol = c; break; }
  }
  if (totalCol < 0) return [];

  var out = [], seen = {};
  for (var r = 1; r < all.length; r++) {
    var ds = _dlvYmd_(all[r][0]);
    if (!ds || seen[ds]) continue;
    // Rows for days not yet filled sum to 0; skipping them keeps a future
    // date out of the series rather than recording it as a zero-delivery day.
    var n = safeNum(all[r][totalCol]);
    if (n > 0) { out.push({ dateStr: ds, actual: n }); seen[ds] = true; }
  }
  return out;
}

/**
 * DELIVERIES: year blocks stacked down the sheet, each twelve month
 * column-pairs wide — even column a date, the next its count. Every row is
 * walked, so all year blocks are picked up, not just the topmost one.
 */
function _dlvFromLegacyTab_(ss) {
  var sheet = ss.getSheetByName('DELIVERIES');
  if (!sheet) return [];
  var all = sheet.getDataRange().getValues();
  var out = [], seen = {};
  for (var r = 1; r < all.length; r++) {
    var row = all[r];
    for (var c = 0; c + 1 < row.length; c += 2) {
      if (!row[c]) continue;
      var ds = _dlvYmd_(row[c]);
      if (!ds || seen[ds]) continue;
      var n = safeNum(row[c + 1]);
      if (n > 0) { out.push({ dateStr: ds, actual: n }); seen[ds] = true; }
    }
  }
  return out;
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — add/update an actual delivery record
// dateStr: 'YYYY-MM-DD', count: number
// ════════════════════════════════════════════════════════════
function addDeliveryRecord(dateStr, count) {
  try {
    var ss    = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('DELIVERIES');
    if (!sheet) throw new Error('DELIVERIES sheet not found');

    var parts = dateStr.split('-');
    var dateObj = parts.length === 3
      ? new Date(parseInt(parts[0]), parseInt(parts[1])-1, parseInt(parts[2]))
      : null;
    // Month index determines which column pair to append to if not found (Jan=0→colA,B; Feb=1→colC,D…)
    var targetMonth = dateObj ? dateObj.getMonth() : -1;

    var all = sheet.getDataRange().getValues();

    // Search all date cells (even-indexed columns) for a matching date
    for (var r = 1; r < all.length; r++) {
      var row = all[r];
      for (var c = 0; c + 1 < row.length; c += 2) {
        var dv = row[c];
        var ds = null;
        if (dv instanceof Date && !isNaN(dv.getTime())) {
          ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
        } else {
          var s3 = String(dv||'').trim();
          if (/^\d{4}-\d{2}-\d{2}/.test(s3)) ds = s3.substring(0,10);
        }
        if (ds === dateStr) {
          sheet.getRange(r + 1, c + 2).setValue(Number(count));
          SpreadsheetApp.flush();
          return { ok: true };
        }
      }
    }

    // Not found — append to the correct month's column pair
    var colBase = targetMonth >= 0 ? targetMonth * 2 : 0; // 0-indexed start column
    var lastRow = 0;
    for (var r2 = 1; r2 < all.length; r2++) {
      if (all[r2][colBase]) lastRow = r2;
    }
    sheet.getRange(lastRow + 2, colBase + 1, 1, 2).setValues([[dateObj || dateStr, Number(count)]]);
    SpreadsheetApp.flush();
    return { ok: true };
  } catch(e) {
    throw new Error('addDeliveryRecord: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// FORECAST sheet — Col A=Date, B=Forecast, C=Actual Delivery, D=%
// ════════════════════════════════════════════════════════════
function getForecastData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('FORECAST');
    if (!sheet) return { records: [] };
    var all = sheet.getDataRange().getValues();
    var records = [];
    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0];
      if (!dv) continue;
      var ds = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
      } else {
        var sv = String(dv).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(sv)) ds = sv.substring(0, 10);
      }
      if (!ds) continue;
      records.push({
        dateStr:  ds,
        forecast: safeNum(all[r][1]),
        actual:   safeNum(all[r][2]),
        pct:      safeNum(all[r][3])
      });
    }
    return { records: records };
  } catch(e) {
    return { records: [] };
  }
}

// ════════════════════════════════════════════════════════════
// WRITE — actual to DELIVERIES + upsert FORECAST sheet
// ════════════════════════════════════════════════════════════
function saveDeliveryWithForecast(dateStr, count, forecast) {
  try {
    // 1. Write actual to DELIVERIES sheet (existing logic)
    addDeliveryRecord(dateStr, count);

    // 2. Upsert FORECAST sheet
    var ss    = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('FORECAST');
    if (!sheet) {
      sheet = ss.insertSheet('FORECAST');
      sheet.getRange(1, 1, 1, 4).setValues([['Date','Forecast','Actual Delivery','%']]);
    }
    var all  = sheet.getDataRange().getValues();
    var parts = dateStr.split('-');
    var dateObj = new Date(parseInt(parts[0]), parseInt(parts[1])-1, parseInt(parts[2]));
    var pct = (forecast > 0 && count > 0) ? Math.round(count / forecast * 100) : 0;

    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0], ds = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
      } else {
        var sv2 = String(dv||'').trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(sv2)) ds = sv2.substring(0,10);
      }
      if (ds === dateStr) {
        var existFcst = safeNum(all[r][1]);
        var useFcst   = forecast > 0 ? forecast : (existFcst > 0 ? existFcst : 0);
        var newPct    = (useFcst > 0 && count > 0) ? Math.round(count / useFcst * 100) : 0;
        sheet.getRange(r+1, 1, 1, 4).setValues([[dateObj, useFcst, count, newPct]]);
        SpreadsheetApp.flush();
        return { ok: true };
      }
    }
    // Not found — append
    sheet.appendRow([dateObj, forecast || '', count, pct]);
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) {
    throw new Error('saveDeliveryWithForecast: ' + e.message);
  }
}

// ════════════════════════════════════════════════════════════
// LOGISTICS — UPDATES sheet, cols A (week label) + H–J (vehicle counts)
// Row 1 = headers; Chiller Vans=H, 3-Ton Trucks=I, Cafe Vans=J
// ════════════════════════════════════════════════════════════
function getLogisticsData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('UPDATES');
    if (!sheet) return { rows: [] };
    var all = sheet.getDataRange().getValues();
    var rows = [];
    for (var r = 1; r < all.length; r++) {
      var wk  = String(all[r][0] || '').trim();
      if (!wk) continue;
      var cv  = safeNum(all[r][7]);  // H = Chiller Vans
      var tv  = safeNum(all[r][8]);  // I = 3-Ton Trucks
      var cfv = safeNum(all[r][9]);  // J = Cafe Vans
      if (cv === 0 && tv === 0 && cfv === 0) continue;
      rows.push({ week: wk, chillerVans: cv, trucks: tv, cafeVans: cfv });
    }
    return { rows: rows };
  } catch(e) { return { error: e.message }; }
}

// ════════════════════════════════════════════════════════════
// LOGISTICS STAFF — "Logistics" sheet in SS_COMPLAINTS
// Row 1 = headers; Col A=Date, B=Vans, C=3 Ton Truck, D=Truck Driver,
// E=Cafe Van, F=Helper, G=Supply Chain Truck, H=Total Staff, I=Delivery
//
// Columns are resolved by reading the header row rather than by fixed
// position, so inserting or reordering a column in the sheet no longer
// silently feeds the wrong figure to a tile. The positional defaults
// below are only used if a header cannot be matched.
// ════════════════════════════════════════════════════════════
function getLogisticsStaffData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('Logistics');
    if (!sheet) return { rows: [] };
    var all = sheet.getDataRange().getValues();
    if (all.length < 2) return { rows: [] };

    // Match each output field to its column by header name.
    var HEADER_MAP = [
      { key: 'chillerVan',       fallback: 1, names: ['vans','van','chiller van','chiller vans'] },
      { key: 'truck3ton',        fallback: 2, names: ['3 ton truck','3 ton trucks','3ton truck','three ton truck'] },
      { key: 'truckDriver',      fallback: 3, names: ['truck driver','truck drivers'] },
      { key: 'cafeVan',          fallback: 4, names: ['cafe van','cafe vans','café van'] },
      { key: 'helper',           fallback: 5, names: ['helper','helpers'] },
      { key: 'supplyChainTruck', fallback: 6, names: ['supply chain truck','supply chain trucks','supplychain truck'] },
      { key: 'totalStaff',       fallback: 7, names: ['total staff','total staffs'] },
      { key: 'delivery',         fallback: 8, names: ['delivery','deliveries','total delivery','total deliveries'] },
      // Cost columns (K–M) feed the Logistics cost page.
      { key: 'vanCost',          fallback: 10, names: ['van cost','vans cost','van costs'] },
      { key: 'truckCost',        fallback: 11, names: ['truck cost','trucks cost','truck costs'] },
      { key: 'helperCost',       fallback: 12, names: ['helper cost','helpers cost','helper costs'] }
    ];
    var normHdr = function(v){ return String(v == null ? '' : v).trim().replace(/\s+/g,' ').toLowerCase(); };
    var hdr = (all[0] || []).map(normHdr);
    var colOf = {};
    HEADER_MAP.forEach(function(f){
      var idx = -1;
      for (var i = 0; i < hdr.length; i++) {
        if (hdr[i] && f.names.indexOf(hdr[i]) !== -1) { idx = i; break; }
      }
      colOf[f.key] = (idx !== -1) ? idx : f.fallback;
    });

    var rows = [];
    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0];
      if (!dv) continue;
      var ds = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
      } else {
        var dp = String(dv).split(/[\/\-]/);
        if (dp.length >= 3) ds = (dp[2].length===4?dp[2]:dp[0])+'-'+pad2(parseInt(dp[1],10))+'-'+pad2(parseInt(dp[0],10));
      }
      if (!ds) continue;
      rows.push({
        ds:               ds,
        chillerVan:       safeNum(all[r][colOf.chillerVan]),
        truck3ton:        safeNum(all[r][colOf.truck3ton]),
        truckDriver:      safeNum(all[r][colOf.truckDriver]),
        cafeVan:          safeNum(all[r][colOf.cafeVan]),
        helper:           safeNum(all[r][colOf.helper]),
        supplyChainTruck: safeNum(all[r][colOf.supplyChainTruck]),
        totalStaff:       safeNum(all[r][colOf.totalStaff]),
        delivery:         safeNum(all[r][colOf.delivery]),
        vanCost:          safeNum(all[r][colOf.vanCost]),
        truckCost:        safeNum(all[r][colOf.truckCost]),
        helperCost:       safeNum(all[r][colOf.helperCost])
      });
    }
    // Diagnostics: what the header row looked like and which column each
    // field resolved to, so a mis-located column is visible on the page
    // instead of silently reading as zero.
    var colLetter = function(i){
      var s = '', n = i;
      while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
      return s;
    };
    var resolved = {};
    Object.keys(colOf).forEach(function(k){
      resolved[k] = { index: colOf[k], letter: colLetter(colOf[k]), header: hdr[colOf[k]] || '' };
    });
    return {
      rows: rows,
      meta: {
        sheetName:   sheet.getName(),
        lastColumn:  sheet.getLastColumn(),
        lastColLetter: colLetter(sheet.getLastColumn() - 1),
        headers:     hdr,
        resolved:    resolved
      }
    };
  } catch(e) { return { rows: [], error: e.message }; }
}

// ════════════════════════════════════════════════════════════
// LOGISTICS INVOICES — supplier invoices, one row per line item
// Sheet "LOGISTICS INVOICES" in SS_COMPLAINTS, created on first save.
// Several invoices may share a month; each keeps its own id so it can be
// listed and removed on its own.
// ════════════════════════════════════════════════════════════
var SHEET_LOGISTICS_INV = 'LOGISTICS INVOICES';
var LOGISTICS_INV_HEADERS = ['Invoice ID','Month','Supplier','Invoice No','Invoice Date',
  'Currency','Line Item','Net Amount','VAT','Line Total','Saved At','Saved By','File URL',
  'Invoice Net','Invoice VAT','Invoice Total','Category'];

function _ensureLogisticsInvSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_LOGISTICS_INV);
  if (!sh) {
    sh = ss.insertSheet(SHEET_LOGISTICS_INV);
    sh.getRange(1, 1, 1, LOGISTICS_INV_HEADERS.length).setValues([LOGISTICS_INV_HEADERS]);
    sh.getRange(1, 1, 1, LOGISTICS_INV_HEADERS.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  // "2026-07" is a date as far as Sheets is concerned; left as a date the
  // month can never be matched back to the page's YYYY-MM again.
  try { sh.getRange('B:B').setNumberFormat('@'); } catch (e) {}
  // Sheets created before the invoice-level total columns existed.
  try {
    if (sh.getLastColumn() < LOGISTICS_INV_HEADERS.length) {
      sh.getRange(1, 1, 1, LOGISTICS_INV_HEADERS.length).setValues([LOGISTICS_INV_HEADERS]);
      sh.getRange(1, 1, 1, LOGISTICS_INV_HEADERS.length).setFontWeight('bold');
    }
  } catch (e) {}
  return sh;
}

// Accepts whatever the Month cell turned into and returns YYYY-MM.
function _normYm_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return v.getFullYear() + '-' + pad2(v.getMonth() + 1);
  var t = String(v == null ? '' : v).trim();
  var m = t.match(/^(\d{4})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad2(parseInt(m[2], 10));
  var d = new Date(t);
  if (!isNaN(d.getTime())) return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  return t;
}

// Maps an invoice line to one of the five cost components. Anything that
// matches none of them is "other", which counts as variable — adjustments and
// one-off charges behave like variable spend, not like the fixed fleet.
function _invCategory_(desc) {
  var d = String(desc || '').toLowerCase();
  if (/fuel|diesel|petrol/.test(d))            return 'fuel';
  if (/salik|toll/.test(d))                    return 'salik';
  if (/helper/.test(d))                        return 'helpers';
  if (/truck/.test(d))                         return 'trucks';
  if (/van/.test(d))                           return 'vans';
  return 'other';
}
function _invIsFixedCat_(c) { return c === 'vans' || c === 'trucks' || c === 'helpers'; }

// ── numeric helpers shared by the parser ──────────────────────
function _invNum_(s) {
  if (s === null || s === undefined) return null;
  var t = String(s).replace(/[^0-9.\-]/g, '');
  if (t === '' || t === '-' || t === '.') return null;
  var n = parseFloat(t);
  return isNaN(n) ? null : n;
}
function _invIsAmountLine_(l) { return /^-?[\d,]+\.\d{1,2}$/.test(l); }
function _invAmountsOn_(l) {
  var m = l.match(/-?[\d,]+\.\d{1,2}/g);
  return m ? m.map(_invNum_).filter(function(n){ return n !== null; }) : [];
}

// ── Parse the text of a supplier invoice into a draft ─────────
// Deliberately conservative: anything it cannot read becomes a warning shown
// on the confirm screen rather than a silently wrong number.
function parseLogisticsInvoiceText(text) {
  var warnings = [];
  var raw = String(text || '').replace(/ /g, ' ');
  var lines = raw.split(/\r?\n/).map(function(s){ return s.trim(); });

  var invoiceNo = '', invoiceDate = '', supplier = '', currency = CFG_CURRENCY_();

  var mNo = raw.match(/#\s*(INV[-\s]?[A-Za-z0-9\-\/]+)/i);
  if (mNo) invoiceNo = mNo[1].replace(/\s+/g, '-').toUpperCase();

  var mDate = raw.match(/Invoice\s*Date\s*[:\-]?\s*([0-9]{1,2}\s+[A-Za-z]{3,}\s+[0-9]{4})/i);
  if (mDate) invoiceDate = mDate[1];

  // An invoice may be billed in a currency other than the market's own, so
  // the text is trusted over the default when it names one explicitly.
  if      (/\bAED\b/.test(raw)) currency = 'AED';
  else if (/\bQAR\b/.test(raw)) currency = 'QAR';
  else if (/\bSAR\b/.test(raw)) currency = 'SAR';
  else if (/\bBHD\b/.test(raw)) currency = 'BHD';
  else if (/\bKWD\b/.test(raw)) currency = 'KWD';
  else if (/\bOMR\b/.test(raw)) currency = 'OMR';
  else if (/\bUSD\b/.test(raw)) currency = 'USD';

  // ── Supplier ────────────────────────────────────────────────
  // The vendor block sits above "TAX INVOICE" and above "Bill To".
  // Both anchors are tried because PDF-to-text conversions order the page
  // differently depending on how the original was laid out.
  var isLabel = function(L){ return L.indexOf(':') > -1 || /^POWERED BY/i.test(L); };
  var isNoise = function(L){
    // Country names are address noise, never the supplier's name. Add your
    // own market's if invoices here print one this list does not have.
    return /@|www\.|\.com|^TRN\b|^VAT\b|United Arab Emirates|Bahrain|Saudi Arabia|Qatar|Kuwait|Oman|^P\.?O\.?\s*Box|^Tel\b|^Phone\b/i.test(L);
  };
  var takeNameFrom = function(idx){
    var block = [];
    for (var j = idx - 1; j >= 0 && block.length < 10; j--) {
      var L = lines[j];
      if (L === '') continue;
      if (isLabel(L)) break;
      block.unshift(L);
    }
    var name = [];
    for (var k = 0; k < block.length; k++) {
      var b = block[k];
      if (isNoise(b)) break;
      if (k > 0 && !/^(LLC|L\.L\.C\.?|FZE|FZCO|WLL|W\.L\.L\.?|LTD|CO\.?)$/i.test(b) && name.length >= 1
          && /[-,\/]|Cluster|Street|Road|Dubai|Abu Dhabi|Sharjah|Ajman/i.test(b)) break;
      name.push(b);
      if (name.length >= 3) break;
    }
    return name.join(' ').replace(/\s+/g, ' ').trim();
  };
  for (var t = 0; t < lines.length && !supplier; t++) {
    if (/TAX\s*INVOICE/i.test(lines[t])) supplier = takeNameFrom(t);
  }
  if (!supplier) {
    for (var t2 = 0; t2 < lines.length && !supplier; t2++) {
      if (/^Bill\s*To\b/i.test(lines[t2])) supplier = takeNameFrom(t2);
    }
  }
  if (!supplier) {
    // Last resort: the first company-looking line on the page.
    for (var t3 = 0; t3 < Math.min(lines.length, 40); t3++) {
      if (/(LLC|L\.L\.C|FZE|FZCO|W\.?L\.?L\.?|LTD)\s*$/i.test(lines[t3]) && !isLabel(lines[t3])) {
        supplier = lines[t3].trim(); break;
      }
    }
  }

  if (!supplier)    warnings.push('Supplier name could not be read — please type it in.');
  if (!invoiceNo)   warnings.push('Invoice number could not be read — please type it in.');
  if (!invoiceDate) warnings.push('Invoice date could not be read — please pick it.');

  // ── Line items ──────────────────────────────────────────────
  // The invoice's own totals are extracted first: they are the oracle the
  // line reading is checked against.
  var subTotal = null, vatTotal = null, grandTotal = null;
  var mSub = raw.match(/Sub\s*Total\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})/i);
  if (mSub) { subTotal = _invNum_(mSub[1]); vatTotal = _invNum_(mSub[2]); grandTotal = _invNum_(mSub[3]); }
  if (subTotal === null || vatTotal === null) {
    var mTax = raw.match(/Standard\s*Rate\s*\([\d.]+%\)\s*([\d,]+\.\d{2})\s+([\d,]+\.\d{2})/i);
    if (mTax) { if (subTotal === null) subTotal = _invNum_(mTax[1]); if (vatTotal === null) vatTotal = _invNum_(mTax[2]); }
  }
  if (grandTotal === null) {
    var mBal = raw.match(/Balance\s*Due\s*[A-Z]{0,3}\s*([\d,]+\.\d{2})/i);
    if (mBal) grandTotal = _invNum_(mBal[1]);
  }
  if (grandTotal === null && subTotal !== null && vatTotal !== null) grandTotal = subTotal + vatTotal;

  // Item headers are numbered 1, 2, 3 … The number may share a line with the
  // description or sit on its own, depending on whether the converter kept the
  // invoice table. Requiring the next expected number rejects the hundreds of
  // "11650 184.8" toll rows and lines like "18 helpers- *1800".
  var starts = [], expected = 1;
  for (var a = 0; a < lines.length; a++) {
    var L2 = lines[a];
    var inline = L2.match(/^(\d{1,2})\s+([A-Za-z#].*)$/);
    if (inline && parseInt(inline[1], 10) === expected) {
      starts.push({ i: a, name: inline[2].trim() }); expected++; continue;
    }
    if (/^\d{1,2}$/.test(L2) && parseInt(L2, 10) === expected) {
      for (var nx = a + 1; nx < Math.min(a + 4, lines.length); nx++) {
        if (lines[nx] === '') continue;
        if (/^[A-Za-z#]/.test(lines[nx])) { starts.push({ i: a, name: lines[nx].trim() }); expected++; }
        break;
      }
    }
  }

  // Each item's block, reduced to an ordered run of amounts and rate markers.
  var TOKEN = /(\d{1,2}(?:\.\d{1,2})?\s*%)|(-?[\d,]*\d\.\d{1,2})/g;
  // The last item ends where the invoice's summary begins. Without this the
  // final block swallows Sub Total and Balance Due, and their figures get read
  // as if they were that item's own.
  // Searched only after the last item begins: these invoices print "Balance
  // Due" in the header too, and anchoring on that would put the summary
  // before every item and disable the bound entirely.
  var summaryAt = lines.length;
  var lastStart = starts.length ? starts[starts.length - 1].i : 0;
  for (var sIdx = lastStart + 1; sIdx < lines.length; sIdx++) {
    // "total AED" in UAE, "total BHD" in Bahrain — any 3-letter code.
    if (/^(sub\s*total|balance\s*due|tax\s*summary|total\s+[A-Z]{3}\b)/i.test(lines[sIdx])) { summaryAt = sIdx; break; }
  }
  var blocks = [];
  for (var b2 = 0; b2 < starts.length; b2++) {
    var from = starts[b2].i;
    var to = (b2 + 1 < starts.length) ? starts[b2 + 1].i : lines.length;
    if (from < summaryAt && to > summaryAt) to = summaryAt;
    var toks = [], m2;
    for (var li = from; li < to; li++) {
      TOKEN.lastIndex = 0;
      while ((m2 = TOKEN.exec(lines[li])) !== null) {
        if (m2[1]) toks.push({ pct: true });
        else toks.push({ n: _invNum_(m2[2]) });
      }
    }
    blocks.push({ name: String(starts[b2].name || '')
                          .replace(/(\s+\d[\d,\.]{2,})+\s*$/, '')
                          .replace(/\s+/g, ' ').trim(), toks: toks });
  }

  // Three ways of reading a block. Which one is right depends on how the
  // converter laid the table out, so rather than assume, all three are tried
  // and the one whose line totals reconcile with the invoice is kept.
  function readBlock(bk, mode) {
    var toks = bk.toks, nums = [], pctAt = -1, i2;
    for (i2 = 0; i2 < toks.length; i2++) {
      if (toks[i2].pct) { if (pctAt < 0) pctAt = nums.length; }
      else nums.push(toks[i2].n);
    }
    if (!nums.length) return null;
    var total = null, tax = null;
    if (mode === 'afterRate') {
      if (pctAt < 0 || pctAt >= nums.length) return null;
      total = nums[pctAt];
      tax = pctAt > 0 ? nums[pctAt - 1] : null;
    } else if (mode === 'lastTwo') {
      total = nums[nums.length - 1];
      tax = nums.length > 1 ? nums[nums.length - 2] : null;
    } else { // largest
      var bi = 0;
      for (i2 = 1; i2 < nums.length; i2++) if (nums[i2] > nums[bi]) bi = i2;
      total = nums[bi];
      tax = bi > 0 ? nums[bi - 1] : null;
    }
    if (total === null) return null;
    if (tax !== null && total < tax) { var t3 = total; total = tax; tax = t3; }
    var taxable = (tax !== null) ? (total - tax) : total;
    return {
      category: _invCategory_(bk.name),
      description: bk.name || 'Line item',
      taxable: Math.round(taxable * 100) / 100,
      vat: tax === null ? 0 : Math.round(tax * 100) / 100,
      total: Math.round(total * 100) / 100
    };
  }

  // Some converters keep each item's figures beside its description; others
  // (Drive's, for these invoices) print every description first, then every
  // "qty rate taxable tax rate%" row, then every line total. Block-based
  // reading cannot work on the second kind, because item 1's figures land
  // after item 2's description.
  //
  // What holds in both: the two amounts immediately before a rate marker are
  // that line's taxable amount and its tax, and the rate markers occur in item
  // order. Pairing those with the item names in order reads either layout.
  function readByRateMarkers() {
    var toks = [], m3;
    for (var li2 = 0; li2 < Math.min(summaryAt, lines.length); li2++) {
      TOKEN.lastIndex = 0;
      while ((m3 = TOKEN.exec(lines[li2])) !== null) {
        if (m3[1]) toks.push({ pct: true });
        else toks.push({ n: _invNum_(m3[2]) });
      }
    }
    var figures = [];
    for (var k3 = 0; k3 < toks.length; k3++) {
      if (!toks[k3].pct) continue;
      var pair = [];
      for (var j3 = k3 - 1; j3 >= 0 && pair.length < 2; j3--) {
        if (toks[j3].n !== undefined) pair.push(toks[j3].n);
      }
      if (pair.length < 2) continue;
      var tax3 = pair[0], taxable3 = pair[1];
      figures.push({ taxable: Math.round(taxable3 * 100) / 100,
                     vat: Math.round(tax3 * 100) / 100,
                     total: Math.round((taxable3 + tax3) * 100) / 100 });
    }
    var out3 = [];
    var n3 = Math.min(figures.length, blocks.length);
    for (var q3 = 0; q3 < n3; q3++) {
      out3.push({ category: _invCategory_(blocks[q3].name),
                  description: blocks[q3].name || ('Line ' + (q3 + 1)),
                  taxable: figures[q3].taxable, vat: figures[q3].vat, total: figures[q3].total });
    }
    return out3;
  }

  var best = null;
  var pairRead = readByRateMarkers();
  if (pairRead.length) {
    var pairSum = 0;
    pairRead.forEach(function(x){ pairSum += x.total; });
    pairSum = Math.round(pairSum * 100) / 100;
    best = { mode: 'rateMarkers', items: pairRead, sum: pairSum, count: pairRead.length,
             full: pairRead.length >= blocks.length,
             err: (grandTotal !== null) ? Math.abs(pairSum - grandTotal) : 0 };
  }

  ['afterRate', 'lastTwo', 'largest'].forEach(function(mode){
    var its = [];
    for (var k2 = 0; k2 < blocks.length; k2++) {
      var it2 = readBlock(blocks[k2], mode);
      if (it2) its.push(it2);
    }
    var sum2 = 0;
    its.forEach(function(x){ sum2 += x.total; });
    sum2 = Math.round(sum2 * 100) / 100;
    var err = (grandTotal !== null) ? Math.abs(sum2 - grandTotal) : (its.length ? 0 : Infinity);
    var cand = { mode: mode, items: its, sum: sum2, err: err, count: its.length,
                 full: its.length >= blocks.length };
    if (!best) { best = cand; return; }
    // A reading that recovers every line beats one that merely adds up.
    if (cand.full !== best.full) { if (cand.full) best = cand; return; }
    if (cand.err < best.err - 0.005) best = cand;
    else if (Math.abs(cand.err - best.err) <= 0.005 && cand.count > best.count) best = cand;
  });

  var items = best ? best.items : [];
  var readMode = best ? best.mode : 'none';

  var sumTotal = 0, sumTaxable = 0;
  items.forEach(function(it){ sumTotal += it.total; sumTaxable += it.taxable; });
  sumTotal = Math.round(sumTotal * 100) / 100;
  sumTaxable = Math.round(sumTaxable * 100) / 100;

  var biggest = 0;
  items.forEach(function(it){ if (it.total > biggest) biggest = it.total; });
  if (grandTotal && items.length && (items.length < 3 || biggest > grandTotal * 0.7)) {
    warnings.push('The reader only recovered ' + items.length + ' line'
      + (items.length === 1 ? '' : 's') + ' from this invoice'
      + (biggest > grandTotal * 0.7 ? ', one of them holding most of the total' : '')
      + '. The breakdown is unreliable — open "Show the text read from the PDF" below and send that text so '
      + 'the reader can be fixed for this layout.');
  }
  var bad = items.filter(function(it){ return it.taxable < 0; });
  if (bad.length) {
    warnings.push(bad.length + ' line' + (bad.length === 1 ? '' : 's') + ' came out with a negative net amount ('
      + bad.map(function(b){ return b.description; }).join(', ') + ') — those were misread. '
      + 'The invoice total below is still correct; fix or delete those lines.');
  }
  if (!items.length) warnings.push('No line items were recognised — add them by hand below, and send me the extracted text so the reader can be tuned.');
  if (grandTotal !== null && items.length && Math.abs(sumTotal - grandTotal) > 1) {
    warnings.push('Line items add up to ' + sumTotal.toFixed(2) + ' but the invoice total reads '
      + grandTotal.toFixed(2) + ' — check the lines below.');
  }
  if (subTotal !== null && items.length && Math.abs(sumTaxable - subTotal) > 1) {
    warnings.push('Net line amounts add up to ' + sumTaxable.toFixed(2)
      + ' but the invoice sub-total reads ' + subTotal.toFixed(2) + '.');
  }

  var ym = '';
  if (invoiceDate) {
    var d = new Date(invoiceDate);
    if (!isNaN(d.getTime())) ym = d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }

  return {
    supplier: supplier, invoiceNo: invoiceNo, invoiceDate: invoiceDate, ym: ym, currency: currency,
    items: items, subTotal: subTotal, vatTotal: vatTotal, grandTotal: grandTotal,
    sumTotal: sumTotal, sumTaxable: sumTaxable, warnings: warnings, readMode: readMode,
    diag: { headersFound: starts.length, blocks: blocks.length, lines: lines.length,
            headerNames: starts.map(function(x){ return x.name; }).slice(0, 12) },
    rawText: raw.length > 12000 ? raw.substring(0, 12000) + '\n… (truncated)' : raw
  };
}

// ── PDF → text, via Drive's PDF-to-Doc conversion (with OCR) ───
// Uses the Drive REST API with the script's own OAuth token, so the Advanced
// Drive Service does not need enabling by hand. DriveApp is referenced when
// filing the original, which is what grants the Drive scope.
function _ocrPdfToText_(blob, name) {
  var token = ScriptApp.getOAuthToken();
  var boundary = '-----KMPInvoiceBoundary' + Date.now();
  var meta = { name: 'ump-ocr-' + (name || 'invoice'), mimeType: 'application/vnd.google-apps.document' };

  var pre = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
          + JSON.stringify(meta) + '\r\n--' + boundary + '\r\nContent-Type: application/pdf\r\n\r\n';
  var post = '\r\n--' + boundary + '--\r\n';
  var payload = Utilities.newBlob(pre).getBytes()
    .concat(blob.getBytes())
    .concat(Utilities.newBlob(post).getBytes());

  var res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=en',
    { method: 'post', contentType: 'multipart/related; boundary=' + boundary,
      payload: payload, headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });

  if (res.getResponseCode() >= 300) {
    throw new Error('Could not convert the PDF (Drive said ' + res.getResponseCode() + '). '
      + 'Re-authorise the script from the Apps Script editor and try again.');
  }
  var fileId = JSON.parse(res.getContentText()).id;
  var text = '';
  try {
    text = DocumentApp.openById(fileId).getBody().getText();
  } finally {
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
  }
  return text;
}

// Converts a file already in Drive, so the PDF bytes cross the network once
// instead of being uploaded again just to be read.
function _ocrDriveFileToText_(fileId, name) {
  var token = ScriptApp.getOAuthToken();
  var res = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + fileId + '/copy?ocrLanguage=en',
    { method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ name: 'ump-ocr-' + (name || 'invoice'),
                                mimeType: 'application/vnd.google-apps.document' }),
      headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) {
    throw new Error('Could not convert the PDF (Drive said ' + res.getResponseCode() + ').');
  }
  var docId = JSON.parse(res.getContentText()).id;
  var text = '';
  try { text = DocumentApp.openById(docId).getBody().getText(); }
  finally { try { DriveApp.getFileById(docId).setTrashed(true); } catch (e) {} }
  return text;
}

// Keeps the original PDFs together so a saved figure can be traced back.
function _umpInvoiceFolder_() {
  var it = DriveApp.getFoldersByName('KMP Logistics Invoices');
  return it.hasNext() ? it.next() : DriveApp.createFolder('KMP Logistics Invoices');
}

// ── Called from the page: read an uploaded PDF into a draft ────
function parseLogisticsInvoiceUpload(base64, filename) {
  try {
    var bytes = Utilities.base64Decode(base64);
    var blob  = Utilities.newBlob(bytes, 'application/pdf', filename || 'invoice.pdf');

    // File it once, then convert that copy in place. Falls back to sending the
    // bytes again only if filing failed.
    var stored = null, storedId = null;
    try {
      var f = _umpInvoiceFolder_().createFile(blob);
      stored = f.getUrl(); storedId = f.getId();
    } catch (e) { /* filing is a convenience; never block the parse on it */ }

    var text = storedId ? _ocrDriveFileToText_(storedId, filename)
                        : _ocrPdfToText_(blob, filename);
    var draft = parseLogisticsInvoiceText(text);
    draft.fileUrl = stored;
    draft.ok = true;
    if (!text || !text.replace(/\s/g, '')) {
      draft.warnings.push('No text came back from the PDF at all — it may be a scan of an image.');
    }
    return draft;
  } catch (e) {
    return { ok: false, error: e.message, warnings: [], items: [] };
  }
}

// Re-reads an invoice from the PDF already filed in Drive. Rows saved by an
// earlier version of the reader carry its mistakes; this re-parses them with
// the current one without the PDF being uploaded again.
function _driveIdFromUrl_(url) {
  var m = String(url || '').match(/[-\w]{25,}/);
  return m ? m[0] : '';
}

// Re-reads every stored invoice that still has its PDF, a few at a time so a
// run stays inside the Apps Script time limit. The caller repeats while
// "remaining" is above zero.
function reparseAllStoredInvoices(max) {
  max = max || 3;
  var res = { ok: true, build: KMP_BUILD, updated: [], skipped: [], failed: [], remaining: 0 };
  try {
    var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sh = ss.getSheetByName(SHEET_LOGISTICS_INV);
    if (!sh) return { ok: false, error: 'No LOGISTICS INVOICES sheet found.' };

    var all = sh.getDataRange().getValues();
    var seen = {}, list = [];
    for (var r = 1; r < all.length; r++) {
      var id = String(all[r][0] || '');
      if (!id || seen[id]) continue;
      seen[id] = 1;
      list.push({ id: id, ym: _normYm_(all[r][1]), supplier: String(all[r][2] || ''),
                  invoiceNo: String(all[r][3] || ''), currency: String(all[r][5] || CFG_CURRENCY_()),
                  fileUrl: String(all[r][12] || '') });
    }

    var done = 0;
    for (var i = 0; i < list.length; i++) {
      var inv = list[i];
      if (!inv.fileUrl) { res.skipped.push(inv.invoiceNo || inv.id); continue; }
      if (done >= max) { res.remaining++; continue; }
      try {
        var d = reparseStoredInvoice(inv.fileUrl);
        if (!d || !d.ok || !d.items || !d.items.length) {
          res.failed.push((inv.invoiceNo || inv.id) + ': ' + ((d && d.error) || 'no line items recovered'));
          done++; continue;
        }
        // Remove the old rows first so a blank invoice number cannot leave a
        // duplicate behind.
        _deleteInvoiceRows_(sh, inv.id, inv.supplier, inv.invoiceNo);
        var sv = saveLogisticsInvoice({
          ym: inv.ym || d.ym, supplier: d.supplier || inv.supplier,
          invoiceNo: d.invoiceNo || inv.invoiceNo, invoiceDate: d.invoiceDate || '',
          currency: d.currency || inv.currency, items: d.items, fileUrl: inv.fileUrl,
          replace: true, invoiceNet: d.subTotal, invoiceVat: d.vatTotal, invoiceTotal: d.grandTotal
        });
        if (sv && sv.ok) res.updated.push((inv.invoiceNo || inv.id) + ' (' + d.items.length + ' lines)');
        else res.failed.push((inv.invoiceNo || inv.id) + ': ' + ((sv && sv.error) || 'save failed'));
        done++;
      } catch (e) {
        res.failed.push((inv.invoiceNo || inv.id) + ': ' + e.message);
        done++;
      }
    }
    _invalidateCache();
    return res;
  } catch (e) { return { ok: false, error: e.message }; }
}

function reparseStoredInvoice(fileUrl) {
  try {
    var id = _driveIdFromUrl_(fileUrl);
    if (!id) {
      return { ok: false, warnings: [], items: [],
               error: 'No stored PDF is linked to this invoice — add it again instead.' };
    }
    var text  = _ocrDriveFileToText_(id, 'reread');
    var draft = parseLogisticsInvoiceText(text);
    draft.fileUrl = fileUrl;
    draft.ok = true;
    return draft;
  } catch (e) {
    return { ok: false, warnings: [], items: [], error: e.message };
  }
}

function saveLogisticsInvoice(payload) {
  try {
    if (!payload) throw new Error('Nothing to save.');
    var items = (payload.items || []).filter(function(it){
      return String(it.description || '').trim() !== '' || _invNum_(it.total) !== null;
    });
    if (!items.length) throw new Error('Add at least one line item before saving.');
    if (!payload.ym) throw new Error('Pick the month this invoice belongs to.');

    var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sh = _ensureLogisticsInvSheet_(ss);
    var all = sh.getDataRange().getValues();

    var supplier  = String(payload.supplier  || '').trim();
    var invoiceNo = String(payload.invoiceNo || '').trim();

    // An edit or re-read names the rows it is replacing, so the old ones go
    // even when the invoice number is blank or has changed.
    if (payload.replaceId) {
      try { _deleteInvoiceRows_(sh, payload.replaceId, supplier, invoiceNo); } catch (e) {}
      all = sh.getDataRange().getValues();
    }

    // Same supplier + invoice number already stored? Replace it rather than
    // silently double-counting the month.
    var dupId = null;
    for (var r = 1; r < all.length; r++) {
      if (String(all[r][2]).trim().toLowerCase() === supplier.toLowerCase() &&
          String(all[r][3]).trim().toLowerCase() === invoiceNo.toLowerCase() && invoiceNo) {
        dupId = String(all[r][0]); break;
      }
    }
    if (dupId && !payload.replace) {
      return { ok: false, duplicate: true,
               error: 'Invoice ' + invoiceNo + ' from ' + supplier + ' is already saved.' };
    }
    if (dupId) _deleteInvoiceRows_(sh, dupId);

    var id = 'INV' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    var now = new Date();
    var who = '';
    try { who = Session.getActiveUser().getEmail() || ''; } catch (e) {}

    // The invoice's own stated totals are authoritative. Line items are a
    // breakdown and may be read imperfectly; the bill's own Sub Total is a
    // single figure and is what the cost must be based on.
    var sumNet = 0, sumVat = 0, sumTot = 0;
    items.forEach(function(it){
      var n = _invNum_(it.taxable) || 0, v = _invNum_(it.vat) || 0;
      var t = _invNum_(it.total); if (t === null) t = n + v;
      sumNet += n; sumVat += v; sumTot += t;
    });
    var hdrNet = _invNum_(payload.invoiceNet);
    var hdrVat = _invNum_(payload.invoiceVat);
    var hdrTot = _invNum_(payload.invoiceTotal);
    if (hdrTot === null || hdrTot <= 0) { hdrNet = sumNet; hdrVat = sumVat; hdrTot = sumTot; }
    if (hdrNet === null) hdrNet = hdrTot - (hdrVat || 0);
    if (hdrVat === null) hdrVat = hdrTot - hdrNet;

    var rows = items.map(function(it){
      var net = _invNum_(it.taxable), vat = _invNum_(it.vat), tot = _invNum_(it.total);
      if (tot === null) tot = (net || 0) + (vat || 0);
      if (net === null) net = tot - (vat || 0);
      return [id, payload.ym, supplier, invoiceNo, payload.invoiceDate || '',
              payload.currency || CFG_CURRENCY_(), String(it.description || '').trim(),
              net, vat || 0, tot, now, who, payload.fileUrl || '',
              hdrNet, hdrVat, hdrTot,
              String(it.category || _invCategory_(it.description))];
    });
    var startRow = sh.getLastRow() + 1;
    sh.getRange(startRow, 2, rows.length, 1).setNumberFormat('@');
    sh.getRange(startRow, 1, rows.length, LOGISTICS_INV_HEADERS.length).setValues(rows);
    _invalidateCache();
    return { ok: true, id: id, lines: rows.length };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Returns how many rows were removed so the caller can tell "deleted" from
// "matched nothing" — the two used to be indistinguishable.
function _deleteInvoiceRows_(sh, id, supplier, invoiceNo) {
  var all = sh.getDataRange().getValues();
  var want = String(id == null ? '' : id).trim();
  var wSup = String(supplier || '').trim().toLowerCase();
  var wNo  = String(invoiceNo || '').trim().toLowerCase();
  var removed = 0;
  for (var r = all.length - 1; r >= 1; r--) {
    var rowId = String(all[r][0] == null ? '' : all[r][0]).trim();
    var hit = (want !== '' && rowId === want);
    // Fall back to supplier + invoice number so a row whose id no longer
    // lines up can still be removed rather than being stuck on the page.
    if (!hit && wNo !== '') {
      hit = (String(all[r][3] || '').trim().toLowerCase() === wNo) &&
            (wSup === '' || String(all[r][2] || '').trim().toLowerCase() === wSup);
    }
    if (hit) { sh.deleteRow(r + 1); removed++; }
  }
  return removed;
}

function deleteLogisticsInvoice(id, supplier, invoiceNo) {
  try {
    var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sh = ss.getSheetByName(SHEET_LOGISTICS_INV);
    if (!sh) return { ok: false, removed: 0, error: 'The LOGISTICS INVOICES sheet was not found.' };
    var removed = _deleteInvoiceRows_(sh, id, supplier, invoiceNo);
    _invalidateCache();
    if (!removed) {
      return { ok: false, removed: 0,
               error: 'Nothing matched that invoice in the sheet (id ' + id + ').' };
    }
    return { ok: true, removed: removed };
  } catch (e) {
    return { ok: false, removed: 0, error: e.message };
  }
}

// Grouped back into invoices for the page.
function getLogisticsInvoiceData(force) {
  var _ck = _srcKey_(_CACHE_INV, [SS_COMPLAINTS_()]);
  if (!force) {
    var hit = _cacheGet_(_ck);
    if (hit) return hit;
  }
  try {
    var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sh = ss.getSheetByName(SHEET_LOGISTICS_INV);
    if (!sh) return { invoices: [] };
    var all = sh.getDataRange().getValues();
    if (all.length < 2) return { invoices: [] };

    var byId = {}, order = [];
    for (var r = 1; r < all.length; r++) {
      var id = String(all[r][0] || '');
      if (!id) continue;
      if (!byId[id]) {
        var dv = all[r][4], ds = '';
        if (dv instanceof Date && !isNaN(dv.getTime())) {
          ds = dv.getDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][dv.getMonth()] + ' ' + dv.getFullYear();
        } else { ds = String(dv || ''); }
        byId[id] = { id: id, ym: _normYm_(all[r][1]), supplier: String(all[r][2] || ''),
                     invoiceNo: String(all[r][3] || ''), invoiceDate: ds,
                     currency: String(all[r][5] || CFG_CURRENCY_()), items: [],
                     net: 0, vat: 0, total: 0,
                     sumNet: 0, sumVat: 0, sumTotal: 0,
                     hdrNet: safeNum(all[r][13]), hdrVat: safeNum(all[r][14]), hdrTotal: safeNum(all[r][15]),
                     savedBy: String(all[r][11] || ''), fileUrl: String(all[r][12] || '') };
        order.push(id);
      }
      var inv = byId[id];
      var net = safeNum(all[r][7]), vat = safeNum(all[r][8]), tot = safeNum(all[r][9]);
      var cat = String(all[r][16] || '').trim().toLowerCase();
      if (!cat) cat = _invCategory_(all[r][6]);
      inv.items.push({ description: String(all[r][6] || ''), taxable: net, vat: vat, total: tot, category: cat });
      inv.sumNet += net; inv.sumVat += vat; inv.sumTotal += tot;
    }
    var out = order.map(function(id){
      var v = byId[id];
      var rd = function(n){ return Math.round(n * 100) / 100; };
      v.sumNet = rd(v.sumNet); v.sumVat = rd(v.sumVat); v.sumTotal = rd(v.sumTotal);
      // Prefer the invoice's own totals; fall back to the line sum for rows
      // saved before those columns existed.
      var useHdr = v.hdrTotal > 0;
      v.net   = rd(useHdr ? v.hdrNet   : v.sumNet);
      v.vat   = rd(useHdr ? v.hdrVat   : v.sumVat);
      v.total = rd(useHdr ? v.hdrTotal : v.sumTotal);
      v.fromHeader = useHdr;
      v.linesMismatch = (v.sumTotal > 0 && Math.abs(v.sumTotal - v.total) > 1);
      return v;
    });
    var payload = { invoices: out, build: KMP_BUILD };
    _cachePut_(_ck, payload);
    return payload;
  } catch (e) { return { invoices: [], error: e.message }; }
}

// ════════════════════════════════════════════════════════════
// WOW DISTRICT — WOW DISTRICT sheet (read-only summary)
// Row 1 = headers (Col A = week range, remaining = district acronyms)
// ════════════════════════════════════════════════════════════
function getWowDistrictData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('WOW DISTRICT');
    if (!sheet) return { headers: [], rows: [] };
    var all = sheet.getDataRange().getValues();
    if (all.length < 2) return { headers: [], rows: [] };
    var hdr = (all[0] || []).slice(1).map(function(h){ return String(h||'').trim(); });
    var rows = [];
    for (var r = 1; r < all.length; r++) {
      var wk = String(all[r][0] || '').trim();
      if (!wk) continue;
      var vals = [];
      for (var c = 1; c <= hdr.length; c++) vals.push(all[r][c] !== undefined ? all[r][c] : null);
      rows.push({ week: wk, values: vals });
    }
    return { headers: hdr, rows: rows };
  } catch(e) { return { error: e.message }; }
}

// ════════════════════════════════════════════════════════════
// DISTRICT DELIVERIES — editable daily delivery by district
// Row 1 = headers (Col A = date, remaining = districts + Total)
// ════════════════════════════════════════════════════════════
function getDistrictDeliveriesData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('DISTRICT DELIVERIES');
    if (!sheet) return { headers: [], rows: [] };
    var all = sheet.getDataRange().getValues();
    if (all.length < 2) return { headers: [], rows: [] };
    var fullHdr = (all[0] || []).map(function(h){ return String(h||'').trim(); });

    // Only read up to and including the first 'Total' column to avoid duplicate summary columns
    var endCol = fullHdr.length;
    for (var c = 1; c < fullHdr.length; c++) {
      if (fullHdr[c].toLowerCase() === 'total') { endCol = c + 1; break; }
    }
    var hdr = fullHdr.slice(1, endCol); // district headers (no date col)

    var rows = [];
    for (var r = 1; r < all.length; r++) {
      var dv = all[r][0];
      if (!dv) continue;
      var ds = null;
      if (dv instanceof Date && !isNaN(dv.getTime())) {
        ds = dv.getFullYear()+'-'+pad2(dv.getMonth()+1)+'-'+pad2(dv.getDate());
      } else {
        ds = String(dv).trim();
        if (!ds) continue;
      }
      var vals = [];
      for (var c2 = 1; c2 < endCol; c2++) vals.push(safeNum(all[r][c2]));
      rows.push({ dateStr: ds, values: vals, sheetRow: r + 1 });
    }
    return { headers: hdr, rows: rows };
  } catch(e) { return { error: e.message }; }
}

// ════════════════════════════════════════════════════════════
// WRITE-BACK — update Target DPD in CAPACITY sheet (Col B)
// weekStr: week range text matching Col A, e.g. "Jun 1 – Jun 7"
// ════════════════════════════════════════════════════════════
function updateCapacityTarget(weekStr, newTarget) {
  try {
    var ss    = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('CAPACITY');
    if (!sheet) throw new Error('CAPACITY sheet not found');
    var all = sheet.getDataRange().getValues();
    for (var r = 1; r < all.length; r++) {
      if (String(all[r][0]||'').trim() === weekStr) {
        sheet.getRange(r + 1, 2).setValue(Number(newTarget));
        SpreadsheetApp.flush();
        _invalidateCache();
        return { ok: true };
      }
    }
    throw new Error('Week row not found: ' + weekStr);
  } catch(e) { throw new Error('updateCapacityTarget: ' + e.message); }
}

// ════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════
// DISTRICT SHIFTS — Early Morning / Morning / Evening per district,
// plus one note per day. Held on its own sheet so DISTRICT DELIVERIES keeps
// its existing shape; the district figures there stay authoritative and are
// rewritten from the shift totals whenever a day is saved.
// ════════════════════════════════════════════════════════════
var SHEET_DISTRICT_SHIFTS = 'DISTRICT SHIFTS';
var DISTRICT_SHIFT_NAMES  = ['Evening', 'Morning', 'Early Morning'];

function _shiftKey_(s) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase(); }
function _isShiftWord_(s) {
  var k = _shiftKey_(s);
  return k === 'evening' || k === 'morning' || k === 'early morning';
}

// Districts are whatever DISTRICT DELIVERIES lists, minus its Total column,
// so the two sheets cannot drift apart.
function _districtNames_(ss) {
  var d = getDistrictDeliveriesData(ss);
  return (d.headers || []).filter(function(h){ return h.toLowerCase().indexOf('total') === -1; });
}

// Reads whatever header shape the sheet already uses rather than imposing one.
// The sheet in use carries the district on row 1 and the shift on row 2, with
// data from row 3; a single header row is also accepted.
function _dsLayout_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var top = sh.getRange(1, 1, Math.min(2, Math.max(sh.getLastRow(), 1)), lastCol).getValues();
  var row1 = top[0] || [];
  var row2 = top.length > 1 ? top[1] : [];

  var twoRow = false;
  for (var c = 1; c < lastCol; c++) { if (_isShiftWord_(row2[c])) { twoRow = true; break; } }

  var colOf = {}, notesCol = -1;
  // A merged district cell reports its value only in the first column of the
  // merge, so the last district seen carries forward across its shifts.
  var carry = '';
  for (var c2 = 1; c2 < lastCol; c2++) {   // column A is the date
    var a = String(row1[c2] == null ? '' : row1[c2]).trim();
    var b = twoRow ? String(row2[c2] == null ? '' : row2[c2]).trim() : '';
    if (a) carry = a;
    var combined = twoRow ? (_shiftKey_(carry) + ' ' + _shiftKey_(b)).trim() : _shiftKey_(a);
    if (!combined) continue;
    if (combined.indexOf('note') > -1 || combined.indexOf('remark') > -1 || combined.indexOf('comment') > -1) {
      if (notesCol === -1) notesCol = c2;
      continue;
    }
    if (colOf[combined] === undefined) colOf[combined] = c2;
  }
  return { twoRow: twoRow, dataStart: twoRow ? 3 : 2, colOf: colOf, notesCol: notesCol, lastCol: lastCol };
}

function _ensureDistrictShiftSheet_(ss, districts) {
  var sh = ss.getSheetByName(SHEET_DISTRICT_SHIFTS);
  if (sh) return sh;               // an existing sheet is used exactly as it stands
  sh = ss.insertSheet(SHEET_DISTRICT_SHIFTS);
  var r1 = ['Date'], r2 = [''];
  districts.forEach(function(d){
    DISTRICT_SHIFT_NAMES.forEach(function(sn, i){ r1.push(i === 0 ? d : ''); r2.push(sn); });
  });
  r1.push('Notes'); r2.push('');
  sh.getRange(1, 1, 1, r1.length).setValues([r1]).setFontWeight('bold');
  sh.getRange(2, 1, 1, r2.length).setValues([r2]).setFontWeight('bold');
  sh.setFrozenRows(2);
  sh.setFrozenColumns(1);
  return sh;
}

function _normDateStr_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
  }
  var t = String(v == null ? '' : v).trim();
  if (!t) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.substring(0, 10);
  // M/D/YYYY as the sheet displays it
  var m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + '-' + pad2(parseInt(m[1], 10)) + '-' + pad2(parseInt(m[2], 10));
  var d = new Date(t);
  if (!isNaN(d.getTime())) return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  return t.substring(0, 10);
}

function getDistrictShiftData(ss) {
  try {
    ss = ss || SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sh = ss.getSheetByName(SHEET_DISTRICT_SHIFTS);
    if (!sh) return { byDate: {}, shifts: DISTRICT_SHIFT_NAMES };
    var lay = _dsLayout_(sh);
    var all = sh.getDataRange().getValues();
    if (all.length < lay.dataStart) return { byDate: {}, shifts: DISTRICT_SHIFT_NAMES, layout: lay.twoRow ? 'two-row' : 'single-row' };

    var byDate = {};
    for (var r = lay.dataStart - 1; r < all.length; r++) {
      var ds = _normDateStr_(all[r][0]);
      if (!ds) continue;
      var rec = { values: {}, notes: lay.notesCol > -1 ? String(all[r][lay.notesCol] || '') : '', sheetRow: r + 1 };
      for (var key in lay.colOf) {
        if (!lay.colOf.hasOwnProperty(key)) continue;
        rec.values[key] = safeNum(all[r][lay.colOf[key]]);
      }
      byDate[ds] = rec;
    }
    return { byDate: byDate, shifts: DISTRICT_SHIFT_NAMES, layout: lay.twoRow ? 'two-row' : 'single-row' };
  } catch (e) { return { byDate: {}, shifts: DISTRICT_SHIFT_NAMES, error: e.message }; }
}

// Saves a day's shift figures exactly as entered, into whatever columns the
// sheet already has, and mirrors the summed district totals into DISTRICT
// DELIVERIES. A district whose three shifts are all blank is left alone there
// rather than being overwritten with a zero.
function saveDistrictShiftRow(payload) {
  try {
    if (!payload || !payload.dateStr) throw new Error('No date given.');
    var ss = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var districts = _districtNames_(ss);
    var sh = _ensureDistrictShiftSheet_(ss, districts);
    var lay = _dsLayout_(sh);

    var all = sh.getDataRange().getValues();
    var target = -1;
    for (var r = lay.dataStart - 1; r < all.length; r++) {
      if (_normDateStr_(all[r][0]) === payload.dateStr) { target = r + 1; break; }
    }
    if (target === -1) {
      target = Math.max(sh.getLastRow() + 1, lay.dataStart);
      var parts = payload.dateStr.split('-');
      sh.getRange(target, 1).setValue(
        new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
    }

    var vals = payload.values || {};
    var totals = [], unmatched = [];
    districts.forEach(function(d){
      var sum = 0, touched = false;
      DISTRICT_SHIFT_NAMES.forEach(function(sn){
        var key = _shiftKey_(d + ' ' + sn);
        var raw = vals[key];
        var n = safeNum(raw);
        sum += n;
        if (raw !== undefined && raw !== null && String(raw) !== '') touched = true;
        var col = lay.colOf[key];
        if (col !== undefined) sh.getRange(target, col + 1).setValue(n);
        else unmatched.push(d + ' ' + sn);
      });
      totals.push({ district: d, total: sum, touched: touched });
    });

    if (lay.notesCol > -1) {
      sh.getRange(target, lay.notesCol + 1).setValue(String(payload.notes || ''));
    } else if (payload.notes) {
      // No notes column in the sheet — add one rather than dropping the note.
      var at = sh.getLastColumn() + 1;
      sh.getRange(1, at).setValue('Notes').setFontWeight('bold');
      sh.getRange(target, at).setValue(String(payload.notes));
      lay.notesCol = at - 1;
    }

    var mirrored = 0, ddRow = 0;
    var dd = ss.getSheetByName('DISTRICT DELIVERIES');
    if (dd) {
      // A day being planned ahead has no row yet, so make one. The row is
      // located by date rather than trusting the caller's row number, which
      // goes stale as soon as anything is inserted on the sheet.
      ddRow = _ensureDistrictDeliveryRow_(dd, payload.dateStr);
      var ddHdr = dd.getRange(1, 1, 1, Math.max(dd.getLastColumn(), 1)).getValues()[0];
      for (var t = 0; t < totals.length; t++) {
        if (!totals[t].touched && totals[t].total === 0) continue;
        for (var c3 = 1; c3 < ddHdr.length; c3++) {
          if (_shiftKey_(ddHdr[c3]) === _shiftKey_(totals[t].district)) {
            dd.getRange(ddRow, c3 + 1).setValue(totals[t].total);
            mirrored++;
            break;
          }
        }
      }
      if (mirrored) _ddSyncTotal_(dd, ddRow, ddHdr);
    }

    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true, totals: totals, mirrored: mirrored, row: target, ddRow: ddRow,
             layout: lay.twoRow ? 'two-row' : 'single-row',
             unmatched: unmatched.slice(0, 8), unmatchedCount: unmatched.length };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Row number on DISTRICT DELIVERIES for a date, creating it if the day has no
// row yet. A day being planned ahead has no row, so one is appended.
function _ensureDistrictDeliveryRow_(dd, dateStr) {
  var all = dd.getDataRange().getValues();
  for (var r = 1; r < all.length; r++) {
    if (_normDateStr_(all[r][0]) === dateStr) return r + 1;
  }
  var parts = dateStr.split('-');
  var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  var row = dd.getLastRow() + 1;
  dd.getRange(row, 1).setValue(d);
  return row;
}

// Keeps the Total column honest after district values change. A Total held as
// a formula is left alone — and copied down for a brand new row — so whatever
// the sheet already does keeps working.
function _ddSyncTotal_(dd, row, ddHdr) {
  try {
    var totCol = -1;
    for (var c = 1; c < ddHdr.length; c++) {
      if (String(ddHdr[c] || '').trim().toLowerCase() === 'total') { totCol = c + 1; break; }
    }
    if (totCol < 0) return;
    var cell = dd.getRange(row, totCol);
    if (cell.getFormula()) return;                       // the sheet computes it
    if (row > 2) {
      var above = dd.getRange(row - 1, totCol);
      if (above.getFormula()) { above.copyTo(cell); return; }
    }
    var vals = dd.getRange(row, 2, 1, totCol - 2).getValues()[0];
    var sum = 0;
    for (var i = 0; i < vals.length; i++) sum += safeNum(vals[i]);
    cell.setValue(sum);
  } catch (e) {}
}

// WRITE-BACK — update a DISTRICT DELIVERIES row
// sheetRow: 1-based row number; colIdxs: 1-based col numbers; values: matching array
// ════════════════════════════════════════════════════════════
function updateDistrictRow(sheetRow, colIdxs, values) {
  try {
    var ss    = SpreadsheetApp.openById(SS_COMPLAINTS_());
    var sheet = ss.getSheetByName('DISTRICT DELIVERIES');
    if (!sheet) throw new Error('DISTRICT DELIVERIES sheet not found');
    for (var i = 0; i < colIdxs.length; i++) {
      sheet.getRange(sheetRow, colIdxs[i]).setValue(Number(values[i]));
    }
    SpreadsheetApp.flush();
    _invalidateCache();
    return { ok: true };
  } catch(e) { throw new Error('updateDistrictRow: ' + e.message); }
}

function pad2(n){ return String(n).length===1?'0'+n:String(n); }

// ── HELPERS ───────────────────────────────────────────────────
function safeNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  // A date left in a value column used to strip down to its digits and come back
  // as a number in the quadrillions, silently wrecking any total holding it.
  if (v instanceof Date) return 0;
  var s = String(v).trim();
  if (!s) return 0;
  // (500) and 500- both mean minus five hundred. Stripping the punctuation made
  // them +500, so a credit was added to a cost instead of taken off it.
  var neg = /^\(.*\)$/.test(s) || /-\s*$/.test(s);
  s = s.replace(/[^0-9.\-]/g, '');
  if (s.lastIndexOf('-') > 0) s = s.replace(/-/g, '');   // a minus anywhere but the front is noise
  var n = parseFloat(s);
  if (isNaN(n)) return 0;
  return (neg && n > 0) ? -n : n;
}

function fmtCellDate(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    try {
      return Utilities.formatDate(val, Session.getScriptTimeZone(), 'd MMM EEE');
    } catch(e) {
      return Utilities.formatDate(val, 'Asia/Dubai', 'd MMM EEE');
    }
  }
  return String(val || '').trim();
}

// ── ACCESS CONTROL ───────────────────────────────────────────
// Sheet: "Access Control" in SS_FINANCIAL
// Columns: A=Email  B=Password  C=Role  D=ResetToken  E=ResetExpiry  F=Status
// Roles: super-admin | admin | editor | viewer
// Status: approved (all users); sheet is auto-migrated on first call
// The super-admin list lives in Config.gs; read via CFG_SUPER_ADMINS_().

// ── PASSWORD STORAGE ─────────────────────────────────────────
// Passwords used to sit in the sheet as typed, which meant anyone who could
// open the file could read them — and people reuse passwords, so the damage
// reached past this dashboard. What is stored now is a salted hash: a one-way
// result that can confirm a password without revealing it.
//
// Format: s1$<rounds>$<salt>$<hash>. The round count travels with each hash,
// so raising _PW_ROUNDS later leaves existing logins working.
//
// Honest limit: Apps Script has no bcrypt or Argon2, so this is iterated
// SHA-256. Far weaker than a purpose-built password hash, immeasurably better
// than plain text. Moving login to a managed identity service removes the
// problem entirely, because then nothing is stored here at all.
var _PW_ROUNDS = 2000;   // lower if login feels slow; old hashes keep working

function _pwHash_(password, salt, rounds) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, salt + '\u0000' + String(password), Utilities.Charset.UTF_8);
  var key = Utilities.newBlob(salt).getBytes();
  // Iterating on the raw bytes avoids a string conversion per round, which is
  // what would actually make this slow.
  for (var i = 0; i < rounds; i++) bytes = Utilities.computeHmacSha256Signature(bytes, key);
  return Utilities.base64Encode(bytes);
}

function _pwMake_(password) {
  var salt = Utilities.getUuid().replace(/-/g, '');
  return 's1$' + _PW_ROUNDS + '$' + salt + '$' + _pwHash_(password, salt, _PW_ROUNDS);
}

function _pwIsHashed_(stored) {
  return /^s1\$\d+\$[0-9a-f]{32}\$/.test(String(stored || ''));
}

// Compares without letting the time taken reveal how much of the value matched.
function _pwEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// legacy:true means the row still held a plain-text password. The caller
// rewrites it as a hash, so accounts convert themselves as people sign in and
// nobody is locked out or asked to reset.
function _pwVerify_(password, stored) {
  stored = String(stored || '');
  if (!stored) return { ok: false, legacy: false };
  if (!_pwIsHashed_(stored)) return { ok: _pwEq_(stored.trim(), String(password)), legacy: true };
  var parts = stored.split('$');
  var rounds = parseInt(parts[1], 10) || _PW_ROUNDS;
  return { ok: _pwEq_(_pwHash_(password, parts[2], rounds), parts[3]), legacy: false };
}

// Writes a hash into column B as literal text, so the sheet cannot reinterpret it.
function _pwWrite_(sheet, row, password) {
  sheet.getRange(row, 2).setNumberFormat('@').setValue(_pwMake_(password));
}

// Reset tokens get hashed too. Left readable, they would let anyone with the
// sheet open take over an account through the reset flow, which would undo the
// point of hashing the passwords. One pass is enough here — a UUID has far more
// entropy than a password, so there is nothing to guess at.
function _tokHash_(token) {
  return Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token), Utilities.Charset.UTF_8));
}

function _tokMatches_(stored, token) {
  stored = String(stored || '').trim();
  if (!stored || !token) return false;
  return _pwEq_(stored, _tokHash_(token)) || _pwEq_(stored, String(token));  // pre-hash tokens still work
}

function _tokWrite_(sheet, row, token, expiry) {
  sheet.getRange(row, 4).setNumberFormat('@').setValue(_tokHash_(token));
  sheet.getRange(row, 5).setValue(expiry.toISOString());
}


function _isSuperAdmin(email) {
  return CFG_SUPER_ADMINS_().indexOf((email||'').trim().toLowerCase()) >= 0;
}

function _acSheet() {
  var ss = SpreadsheetApp.openById(SS_FINANCIAL_());
  var sh = ss.getSheetByName('Access Control');
  if (!sh) {
    // Brand-new sheet — create with headers and seed Super Admins
    sh = ss.insertSheet('Access Control');
    sh.appendRow(['Email','Password','Role','ResetToken','ResetExpiry','Status']);
    CFG_SUPER_ADMINS_().forEach(function(e) {
      sh.appendRow([e, '', 'super-admin', '', '', 'approved']);
    });
    return sh;
  }

  // Migrate existing sheet: add Status column if missing, fix Super Admin roles
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var hasStatus = headers.indexOf('Status') >= 0;
  if (!hasStatus) {
    var statusCol = sh.getLastColumn() + 1;
    sh.getRange(1, statusCol).setValue('Status');
    var lastRow = sh.getLastRow();
    if (lastRow > 1) {
      for (var r = 2; r <= lastRow; r++) {
        sh.getRange(r, statusCol).setValue('approved');
      }
    }
  }

  // Upgrade Super Admin role in sheet if still 'admin'
  var allVals = sh.getDataRange().getValues();
  for (var i = 1; i < allVals.length; i++) {
    var rowEmail = String(allVals[i][0]||'').trim().toLowerCase();
    var rowRole  = String(allVals[i][2]||'').trim();
    if (_isSuperAdmin(rowEmail) && rowRole !== 'super-admin') {
      sh.getRange(i+1, 3).setValue('super-admin');
    }
  }

  return sh;
}

// Register — auto-approved as Viewer (@calo.app only)
function registerUser(email, password) {
  try {
    email = (email||'').trim().toLowerCase();
    if (!email.endsWith('@calo.app')) return {ok:false, err:'Only @calo.app emails are allowed.'};
    if (!password || password.length < 6) return {ok:false, err:'Password must be at least 6 characters.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]||'').trim().toLowerCase() === email) {
        return {ok:false, err:'This email is already registered.'};
      }
    }
    var role = _isSuperAdmin(email) ? 'super-admin' : 'viewer';
    sheet.appendRow([email, '', role, '', '', 'approved']);
    _pwWrite_(sheet, sheet.getLastRow(), password);
    return {ok:true, role:role, email:email};
  } catch(e) { return {ok:false, err:e.message}; }
}

// Get all users — Super Admin only
function getUsers(callerEmail) {
  try {
    if (!_isSuperAdmin((callerEmail||'').trim().toLowerCase())) return {ok:false, err:'Not authorized.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    // Determine which column is Status (may be col 5 or 6 depending on migration)
    var headers = rows[0];
    var statusIdx = headers.indexOf('Status');
    if (statusIdx < 0) statusIdx = 5;
    var out = [];
    for (var i = 1; i < rows.length; i++) {
      var e = String(rows[i][0]||'').trim().toLowerCase();
      if (!e) continue;
      out.push({
        email:    e,
        role:     String(rows[i][2]||'viewer').trim(),
        status:   String(rows[i][statusIdx]||'approved').trim() || 'approved',
        hasPass:  !!(String(rows[i][1]||'').trim()),
        // The password itself is never sent anywhere. secured says whether the
        // row has been converted from plain text yet.
        secured:  _pwIsHashed_(rows[i][1]),
        hasToken: !!(String(rows[i][3]||'').trim())
      });
    }
    return {ok:true, users:out};
  } catch(e) { return {ok:false, err:e.message}; }
}

// Update a user's role — Super Admin only; cannot change other Super Admins
function updateUserRole(callerEmail, targetEmail, newRole) {
  try {
    if (!_isSuperAdmin(callerEmail)) return {ok:false, err:'Not authorized.'};
    targetEmail = (targetEmail||'').trim().toLowerCase();
    // Super Admins can change any role including super-admin
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]||'').trim().toLowerCase() !== targetEmail) continue;
      sheet.getRange(i+1,3).setValue((newRole||'viewer').trim());
      return {ok:true};
    }
    return {ok:false, err:'User not found.'};
  } catch(e) { return {ok:false, err:e.message}; }
}

// Remove a user — Super Admin only; cannot remove Super Admins
function removeUser(callerEmail, targetEmail) {
  try {
    if (!_isSuperAdmin(callerEmail)) return {ok:false, err:'Not authorized.'};
    targetEmail = (targetEmail||'').trim().toLowerCase();
    if (_isSuperAdmin(targetEmail)) return {ok:false, err:'Cannot remove a Super Admin.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]||'').trim().toLowerCase() !== targetEmail) continue;
      sheet.deleteRow(i+1);
      return {ok:true};
    }
    return {ok:false, err:'User not found.'};
  } catch(e) { return {ok:false, err:e.message}; }
}

// User changes their own password
function changeOwnPassword(email, currentPass, newPass) {
  try {
    email = (email||'').trim().toLowerCase();
    if (!newPass || newPass.length < 6) return {ok:false, err:'New password must be at least 6 characters.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]||'').trim().toLowerCase() !== email) continue;
      var stored = String(rows[i][1]||'').trim();
      if (stored && !_pwVerify_(currentPass, stored).ok) {
        return {ok:false, err:'Current password is incorrect.'};
      }
      _pwWrite_(sheet, i+1, newPass);
      return {ok:true};
    }
    return {ok:false, err:'User not found.'};
  } catch(e) { return {ok:false, err:e.message}; }
}

function checkLogin(email, password) {
  try {
    var sheet = _acSheet(); // also runs migration (adds Status col, upgrades SA roles)
    var rows  = sheet.getDataRange().getValues();
    var headers = rows[0];
    var statusIdx = headers.indexOf('Status');
    if (statusIdx < 0) statusIdx = 5;
    for (var i = 1; i < rows.length; i++) {
      var rowEmail  = String(rows[i][0] || '').trim().toLowerCase();
      var rowPass   = String(rows[i][1] || '').trim();
      var rowRole   = String(rows[i][2] || 'viewer').trim();
      var rowStatus = String(rows[i][statusIdx] || 'approved').trim() || 'approved';
      if (!rowEmail) continue;
      if (rowEmail !== email.trim().toLowerCase()) continue;
      if (rowStatus === 'rejected') return {ok:false, err:'Your access has been revoked. Contact your administrator.'};
      // New user — no password set yet
      if (!rowPass) return {ok: false, newUser: true, email: rowEmail};
      var v = _pwVerify_(password, rowPass);
      if (!v.ok) return {ok: false};
      // Signing in with a password the sheet still held in the clear is the
      // moment to replace it with a hash. Silent, and nobody has to reset.
      if (v.legacy) { try { _pwWrite_(sheet, i+1, password); } catch (e) {} }
      return {ok: true, role: rowRole, email: rowEmail};
    }
    return {ok: false};
  } catch(e) {
    return {ok: false, err: e.message};
  }
}

// Add a user by email — Super Admin only; user sets their own password on first login
function addUserByAdmin(callerEmail, targetEmail) {
  try {
    if (!_isSuperAdmin((callerEmail||'').trim().toLowerCase())) return {ok:false, err:'Not authorized.'};
    targetEmail = (targetEmail||'').trim().toLowerCase();
    if (!targetEmail.endsWith('@calo.app')) return {ok:false, err:'Only @calo.app emails are allowed.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]||'').trim().toLowerCase() === targetEmail) {
        return {ok:false, err:'This email is already in the system.'};
      }
    }
    var role = _isSuperAdmin(targetEmail) ? 'super-admin' : 'viewer';
    sheet.appendRow([targetEmail, '', role, '', '', 'approved']);
    return {ok:true, email:targetEmail};
  } catch(e) { return {ok:false, err:e.message}; }
}

// Called when a new user sets their password for the first time
function setPassword(email, newPass) {
  try {
    if (!newPass || newPass.length < 6) return {ok: false, err: 'Password must be at least 6 characters.'};
    var sheet = _acSheet();
    var rows  = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var rowEmail = String(rows[i][0] || '').trim().toLowerCase();
      if (rowEmail !== email.trim().toLowerCase()) continue;
      var rowPass = String(rows[i][1] || '').trim();
      if (rowPass) return {ok: false, err: 'Password already set. Use Forgot Password to reset.'};
      _pwWrite_(sheet, i + 1, newPass); // col B — stored as a hash
      // Mark as approved when setting password for first time (Super Admin pre-seeded users)
      if (!String(rows[i][5]||'').trim()) sheet.getRange(i+1,6).setValue('approved');
      var rowRole = String(rows[i][2] || 'viewer').trim();
      return {ok: true, role: rowRole, email: rowEmail};
    }
    return {ok: false, err: 'Email not found.'};
  } catch(e) {
    return {ok: false, err: e.message};
  }
}

// Sends a password-reset email with a 1-hour token
function sendPasswordReset(email) {
  try {
    var sheet = _acSheet();
    var rows  = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var rowEmail = String(rows[i][0] || '').trim().toLowerCase();
      if (rowEmail !== email.trim().toLowerCase()) continue;
      // Generate token
      var token   = Utilities.getUuid();
      var expiry  = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      _tokWrite_(sheet, i + 1, token, expiry);  // cols D, E — token stored hashed
      // Build reset link — get the deployed web app URL
      var appUrl  = ScriptApp.getService().getUrl();
      var link    = appUrl + '?reset=' + token;
      MailApp.sendEmail({
        to: rowEmail,
        subject: 'CALO KMP Dashboard — Password Reset',
        htmlBody:
          '<p>Hi,</p>' +
          '<p>Click the link below to reset your password. This link expires in 1 hour.</p>' +
          '<p><a href="' + link + '" style="background:#00C07F;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">Reset My Password</a></p>' +
          '<p>If you did not request this, ignore this email.</p>' +
          '<p>— CALO KMP Operation Dashboard</p>'
      });
      return {ok: true};
    }
    // Always return ok to avoid email enumeration
    return {ok: true};
  } catch(e) {
    return {ok: false, err: e.message};
  }
}

// Sends a password-reset link for targetEmail TO the calling Super Admin's email
function sendPasswordResetToAdmin(callerEmail, targetEmail) {
  try {
    if (!_isSuperAdmin((callerEmail||'').trim().toLowerCase())) return {ok:false, err:'Not authorized.'};
    var sheet = _acSheet();
    var rows  = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var rowEmail = String(rows[i][0] || '').trim().toLowerCase();
      if (rowEmail !== (targetEmail||'').trim().toLowerCase()) continue;
      var token  = Utilities.getUuid();
      var expiry = new Date(Date.now() + 60 * 60 * 1000);
      _tokWrite_(sheet, i + 1, token, expiry);
      var appUrl = ScriptApp.getService().getUrl();
      var link   = appUrl + '?reset=' + token;
      MailApp.sendEmail({
        to: callerEmail.trim().toLowerCase(),
        subject: 'CALO KMP — Password Reset Link for ' + targetEmail,
        htmlBody:
          '<p>Hi Super Admin,</p>' +
          '<p>Here is the password reset link for <strong>' + targetEmail + '</strong>. Share it with the user or use it to set their password. Expires in 1 hour.</p>' +
          '<p><a href="' + link + '" style="background:#00C07F;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">Reset Password for ' + targetEmail + '</a></p>' +
          '<p>— CALO KMP Operation Dashboard</p>'
      });
      return {ok: true};
    }
    return {ok: false, err: 'User not found.'};
  } catch(e) { return {ok: false, err: e.message}; }
}

// Validates a reset token, returns email if valid
function validateResetToken(token) {
  try {
    if (!token) return {ok: false};
    var sheet = _acSheet();
    var rows  = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var storedToken = String(rows[i][3] || '').trim();
      var expiryStr   = String(rows[i][4] || '').trim();
      if (!_tokMatches_(storedToken, token)) continue;
      if (!expiryStr) return {ok: false, err: 'Token invalid.'};
      if (new Date() > new Date(expiryStr)) return {ok: false, err: 'Reset link has expired. Please request a new one.'};
      return {ok: true, email: String(rows[i][0]).trim().toLowerCase()};
    }
    return {ok: false, err: 'Invalid or expired reset link.'};
  } catch(e) {
    return {ok: false, err: e.message};
  }
}

// Sets a new password using a valid reset token
function resetPasswordWithToken(token, newPass) {
  try {
    if (!newPass || newPass.length < 6) return {ok: false, err: 'Password must be at least 6 characters.'};
    var sheet = _acSheet();
    var rows  = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var storedToken = String(rows[i][3] || '').trim();
      var expiryStr   = String(rows[i][4] || '').trim();
      if (!_tokMatches_(storedToken, token)) continue;
      if (!expiryStr || new Date() > new Date(expiryStr)) return {ok: false, err: 'Reset link has expired.'};
      _pwWrite_(sheet, i + 1, newPass); // col B — new password, hashed
      sheet.getRange(i + 1, 4).setValue('');      // col D — clear token
      sheet.getRange(i + 1, 5).setValue('');      // col E — clear expiry
      var rowRole = String(rows[i][2] || 'viewer').trim();
      return {ok: true, role: rowRole, email: String(rows[i][0]).trim().toLowerCase()};
    }
    return {ok: false, err: 'Invalid or expired reset link.'};
  } catch(e) {
    return {ok: false, err: e.message};
  }
}

// How much of the sheet is still readable. Super Admin only.
function auditPasswordStorage(callerEmail) {
  try {
    if (!_isSuperAdmin((callerEmail||'').trim().toLowerCase())) return {ok:false, err:'Not authorized.'};
    var rows = _acSheet().getDataRange().getValues();
    var hashed = 0, plain = 0, notSet = 0, plainEmails = [], tokens = 0;
    for (var i = 1; i < rows.length; i++) {
      var email = String(rows[i][0]||'').trim();
      if (!email) continue;
      var pw = String(rows[i][1]||'').trim();
      if (!pw) notSet++;
      else if (_pwIsHashed_(pw)) hashed++;
      else { plain++; plainEmails.push(email); }
      var tok = String(rows[i][3]||'').trim();
      if (tok && !/^[A-Za-z0-9+\/]{43}=$/.test(tok)) tokens++;   // still a raw UUID
    }
    return {ok:true, hashed:hashed, plaintext:plain, notSet:notSet,
            plaintextEmails:plainEmails, rawTokens:tokens,
            allSecure:(plain === 0 && tokens === 0)};
  } catch(e) { return {ok:false, err:e.message}; }
}

// Converts every remaining plain-text password in place. Everyone's existing
// password keeps working — hashing what is already stored produces exactly what
// their next login will be checked against. Super Admin only.
function hashAllPlaintextPasswords(callerEmail) {
  try {
    if (!_isSuperAdmin((callerEmail||'').trim().toLowerCase())) return {ok:false, err:'Not authorized.'};
    var sheet = _acSheet();
    var rows = sheet.getDataRange().getValues();
    var converted = 0, clearedTokens = 0;
    for (var i = 1; i < rows.length; i++) {
      if (!String(rows[i][0]||'').trim()) continue;
      var pw = String(rows[i][1]||'').trim();
      if (pw && !_pwIsHashed_(pw)) { _pwWrite_(sheet, i+1, pw); converted++; }
      // Any reset link already in flight was issued against a readable token,
      // so retire it rather than leave it usable.
      var tok = String(rows[i][3]||'').trim();
      if (tok && !/^[A-Za-z0-9+\/]{43}=$/.test(tok)) {
        sheet.getRange(i+1, 4).setValue('');
        sheet.getRange(i+1, 5).setValue('');
        clearedTokens++;
      }
    }
    SpreadsheetApp.flush();
    return {ok:true, converted:converted, clearedTokens:clearedTokens};
  } catch(e) { return {ok:false, err:e.message}; }
}

// ── COMMENTS ─────────────────────────────────────────────────
// Sheet: "Comments" in SS_FINANCIAL
// Columns: A=Timestamp  B=Email  C=Page  D=Text
function getComments(page) {
  try {
    var ss    = SpreadsheetApp.openById(SS_FINANCIAL_());
    var sheet = ss.getSheetByName('Comments');
    if (!sheet) return [];
    var rows  = sheet.getDataRange().getValues();
    var out   = [];
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][2]||'').trim().toLowerCase() !== (page||'').toLowerCase()) continue;
      out.push({time: rows[i][0], email: String(rows[i][1]||''), text: String(rows[i][3]||'')});
    }
    return out;
  } catch(e) { return []; }
}

function addComment(page, text) {
  try {
    if (!text || !text.trim()) return {ok: false, err: 'Empty comment.'};
    var email = Session.getActiveUser().getEmail();
    var ss    = SpreadsheetApp.openById(SS_FINANCIAL_());
    var sheet = ss.getSheetByName('Comments');
    if (!sheet) {
      sheet = ss.insertSheet('Comments');
      sheet.appendRow(['Timestamp','Email','Page','Text']);
    }
    sheet.appendRow([new Date(), email, page||'', text.trim()]);
    return {ok: true};
  } catch(e) { return {ok: false, err: e.message}; }
}

function fmtMonthLabel(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    try {
      return Utilities.formatDate(val, Session.getScriptTimeZone(), 'MMMM yyyy');
    } catch(e) {
      return Utilities.formatDate(val, 'Asia/Dubai', 'MMMM yyyy');
    }
  }
  return String(val || '').trim();
}
