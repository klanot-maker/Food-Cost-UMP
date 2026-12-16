// The Monthly Delivery Summary tab: months across the columns, metrics down
// column A, no year anywhere in it, and a December that reads #DIV/0!.
const fs   = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name +
              (ok ? '' : '\n          got  ' + JSON.stringify(got) +
                         '\n          want ' + JSON.stringify(want)));
  ok ? pass++ : fail++;
};

let SHEETS = {}, NAME = '2026 Delivery Summary';
global.SpreadsheetApp = {
  openById: id => {
    if (!SHEETS[id]) throw new Error('no such workbook: ' + id);
    return {
      getName: () => NAME,
      getSheetByName: n => SHEETS[id][n]
        ? { getDataRange: () => ({ getValues: () => SHEETS[id][n] }) } : null
    };
  }
};
global.PropertiesService = { getScriptProperties: () => ({ getProperty: () => null }) };
global.CacheService = { getScriptCache: () => ({ get: () => null, put: () => {} }) };
global.Utilities = { formatDate: () => '' };
global.Session  = { getScriptTimeZone: () => 'Asia/Dubai' };
eval(fs.readFileSync(path.join(ROOT, 'Dashboard.gs'), 'utf8'));

// Column A and the twelve month columns exactly as the live tab has them,
// blank spacer rows and the mid-block heading included.
const BARE = ['January','February','March','April','May','June','July',
              'August','September','October','November','December'];
// The tab as it now stands: the year is in each header, and it runs on into
// the next year. It was written as bare month names first, and the reader
// still has to take both — a market that has not relabelled its own copy
// should not stop working.
const MONTHS = BARE.map(m => m + ' 2026');
const row = (label, ...v) => [label, ...v];
const TAB = [
  row('Metric', ...MONTHS),
  row('Total Delivery',      106256, 84096, 59664, 105427, 102065, 119622, 110014, 100108, 128188, 126534, 115422, ''),
  row('Total Meals',         339477, 272562, 190958, 333936, 326948, 376373, 358299, 331688, 430629, 434565, 392531, ''),
  row('Total Staff On Duty',   5633, 5350, 4021, 4783, 5324, 5660, 5819, 5774, 6412, 7000, 6263, ''),
  row('Total Staff (K+S=D) + Ave. Outsource Staff', 221, 219, 177, 204, 214, 220, 212, 210, 238, 249, 388, ''),
  row('Average Meal / Delivery', 3.19, 3.24, 3.20, 3.17, 3.20, 3.15, 3.26, 3.31, 3.36, 3.43, 3.40, '#DIV/0!'),
  // November read 297 here until the amber flag pointed at it; the sheet now
  // says 1012, which is what 392,531 ÷ 388 comes to.
  row('Average Meal / Staff',    1536, 1245, 1079, 1637, 1528, 1711, 1690, 1579, 1809, 1745, 1012, '#DIV/0!'),
  row('', '', '', '', '', '', '', '', '', '', '', '', ''),
  row('', '', '', '', '', '', '', '', '', '', '', '', ''),
  row('Delivery Productivity', '', '', '', '', '', '', '', '', '', '', '', ''),
  row('DPD AVG',       4830, 4205, 2712, 4792, 4860, 5437, 4783, 4767, 5827, 5752, 5496, ''),
  row('STAFF AVG ',     221,  219,  177,  204,  214,  220,  212,  210,  238,  249,  388, ''),
  row('DEL PER STAFF',   22,   19,   15,   23,   23,   25,   23,   23,   24,   23,   14, '#DIV/0!'),
];
SHEETS = { S: { 'Monthly Delivery Summary': TAB } };

const out = _dsReadSummary_('S');

// ── the year, which is nowhere in the tab ───────────────────
t('every month of the workbook year is keyed',
  Object.keys(out.months).sort().slice(0, 3), ['2026-01', '2026-02', '2026-03']);
t('twelve of them', Object.keys(out.months).length, 12);
t('the year comes from the header itself', out.headerHasYear, true);
t('with no Year row needed', out.hasYearRow, false);
t('and the workbook name is only the fallback', out.sheetYear, '2026');

// ── the figures ─────────────────────────────────────────────
t('October reads straight off the sheet', out.months['2026-10'],
  { ym: '2026-10', delivery: 126534, meals: 434565, staffOnDuty: 7000, staff: 249,
    mealPerDelivery: 3.43, mealPerStaff: 1745, dpdAvg: 5752, staffAvg: 249, delPerStaff: 23 });
t('a trailing space in "STAFF AVG " does not lose the row',
  out.months['2026-01'].staffAvg, 221);
t('the long staff label is matched on its opening words',
  out.months['2026-01'].staff, 221);
t('the mid-block heading is not read as a metric',
  out.months['2026-01'].hasOwnProperty('deliveryProductivity'), false);

// ── December, which has not happened ────────────────────────
// #DIV/0! is not zero. safeNum would make it 0 and the tile would claim the
// average meal per delivery was 0.00 rather than that there is no figure.
t('a spreadsheet error reads as no figure, not as zero',
  [out.months['2026-12'].mealPerDelivery, out.months['2026-12'].delPerStaff], [null, null]);
t('and an empty cell likewise', out.months['2026-12'].delivery, null);

// ── headers stored as dates, which is what Sheets does ──────
// Typing "November 2026" into a cell makes a date, not text. getValues()
// returns a Date whose string form matches no month, and a tab full of good
// headers then reports having none.
{
  const dated = TAB.map(r => r.slice());
  dated[0] = ['Metric', ...BARE.map((_, i) => new Date(2026, i, 1))];
  SHEETS.D = { 'Monthly Delivery Summary': dated };
  const d = _dsReadSummary_('D');
  t('a header stored as a date is still a month',
    Object.keys(d.months).sort().slice(0, 2), ['2026-01', '2026-02']);
  t('with the year taken from the date itself', d.headerHasYear, true);
  t('and the figures land on the right month', d.months['2026-11'].dpdAvg, 5496);
}
{
  // Short names, and a hyphen between the two parts.
  const abbr = TAB.map(r => r.slice());
  abbr[0] = ['Metric', ...['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    .map(m => m + '-2026')];
  SHEETS.A = { 'Monthly Delivery Summary': abbr };
  t('"Nov-2026" reads as readily as "November 2026"',
    _dsReadSummary_('A').months['2026-11'].dpdAvg, 5496);
}
{
  // When it genuinely cannot find a month row, say what was there instead.
  SHEETS.Q = { 'Monthly Delivery Summary': [['Metric', 'Q1', 'Q2'], ['Total Delivery', 1, 2]] };
  const e = _dsReadSummary_('Q').error || '';
  t('and a tab with no months says what row 1 held', /row 1 begins: "Metric", "Q1", "Q2"/.test(e), true);
}

// ── the older shape: bare month names ───────────────────────
{
  const bare = TAB.map(r => r.slice());
  bare[0] = ['Metric', ...BARE];
  SHEETS.B = { 'Monthly Delivery Summary': bare };
  const b = _dsReadSummary_('B');
  t('bare month names still read, with the year off the workbook name',
    b.months['2026-10'].dpdAvg, 5752);
  t('and that is reported as a fallback', [b.headerHasYear, b.sheetYear], [false, '2026']);
}
{
  // Two years side by side, which is what the headers now allow.
  const two = [['Metric', 'November 2026', 'December 2026', 'January 2027'],
               ['Total Delivery', 115422, '', ''],
               ['DPD AVG',          5496, '', 3000]];
  SHEETS.TWO = { 'Monthly Delivery Summary': two };
  const r = _dsReadSummary_('TWO');
  t('headers carrying their own year keep the years apart',
    Object.keys(r.months).sort(), ['2026-11', '2026-12', '2027-01']);
  t('even though the workbook is still called 2026',
    r.months['2027-01'].dpdAvg, 3000);
}

// ── a Year row, once they add one ───────────────────────────
{
  const bare = TAB.map(r => r.slice()); bare[0] = ['Metric', ...BARE];
  const withYear = [['Year', ...BARE.map(() => 2026)], ...bare];
  SHEETS.Y = { 'Monthly Delivery Summary': withYear };
  const y = _dsReadSummary_('Y');
  t('a Year row is used when it is there', y.hasYearRow, true);
  t('and keys the months the same way', y.months['2026-10'].dpdAvg, 5752);
}
{
  // The point of the Year row: two years side by side in one workbook.
  const hdr  = ['Metric', 'November', 'December', 'January', 'February'];
  const yrow = ['Year',       2026,       2026,      2027,       2027];
  const two  = [yrow, hdr,
    ['Total Delivery', 115422, 0, 90000, 95000],
    ['DPD AVG',          5496, 0,  3000,  3200]];
  SHEETS.T = { 'Monthly Delivery Summary': two };
  const r = _dsReadSummary_('T');
  t('two years in one workbook stay apart',
    Object.keys(r.months).sort(), ['2026-11', '2026-12', '2027-01', '2027-02']);
  t('and each keeps its own figures',
    [r.months['2026-11'].dpdAvg, r.months['2027-01'].dpdAvg], [5496, 3000]);
}

// ── when things are missing ─────────────────────────────────
t('an unconfigured id is not an error', _dsReadSummary_('').configured, false);
t('a workbook that will not open says so',
  /cannot open/.test(_dsReadSummary_('NOPE').error || ''), true);
SHEETS.E = { Other: [[1]] };
t('a workbook with no such tab says which tab',
  /no tab called "Monthly Delivery Summary"/.test(_dsReadSummary_('E').error || ''), true);
SHEETS.N = { 'Monthly Delivery Summary': [['Metric', 'Q1', 'Q2'], ['Total Delivery', 1, 2]] };
t('a tab with no month names says so',
  /no row of month names/.test(_dsReadSummary_('N').error || ''), true);
{
  // Bare headers, no Year row, and no year in the workbook name either —
  // there is then nothing to file a month under, and guessing one would put
  // real figures in a year nobody chose.
  NAME = 'Delivery Summary';
  const bare = TAB.map(r => r.slice());
  bare[0] = ['Metric', ...BARE];
  SHEETS.X = { 'Monthly Delivery Summary': bare };
  const x = _dsReadSummary_('X');
  t('with no year anywhere, nothing is filed under a guess',
    Object.keys(x.months).length, 0);
  // But headers carrying their own year need no help from the name.
  SHEETS.X2 = { 'Monthly Delivery Summary': TAB };
  t('while year-bearing headers do not need the workbook name at all',
    Object.keys(_dsReadSummary_('X2').months).length, 12);
  NAME = '2026 Delivery Summary';
}

// ── the reconciliation the tiles use ────────────────────────
// Lifted from Index.html so the test runs the shipped comparison.
const idx = fs.readFileSync(path.join(ROOT, 'Index.html'), 'utf8');
eval(idx.slice(idx.indexOf('function _dsCheck_('), idx.indexOf('/** One row. Amber where')));

const oct = out.months['2026-10'], nov = out.months['2026-11'];
t('October: meals per staff reconciles, so no flag',
  _dsCheck_(oct.mealPerStaff, oct.meals / oct.staff), null);
t('October: delivery per staff reconciles',
  _dsCheck_(oct.delPerStaff, oct.dpdAvg / oct.staffAvg), null);
t('October: meals per delivery reconciles despite the rounding to 2dp',
  _dsCheck_(oct.mealPerDelivery, oct.meals / oct.delivery), null);

t('November now reconciles, so nothing is flagged',
  [_dsCheck_(nov.mealPerStaff, nov.meals / nov.staff),
   _dsCheck_(nov.mealPerDelivery, nov.meals / nov.delivery),
   _dsCheck_(nov.delPerStaff, nov.dpdAvg / nov.staffAvg)], [null, null, null]);
t('and a cell that does drift is still caught',
  Math.round(_dsCheck_(297, nov.meals / nov.staff).expected), 1012);
t('a missing figure is never flagged', _dsCheck_(null, 1000), null);
t('nor is one with nothing to check it against', _dsCheck_(23, null), null);

console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
