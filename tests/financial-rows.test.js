// Adding a row to the "Financial cost" sheet should not need a script change.
//
// The reader walks the labels in column A rather than reading fixed row
// numbers, so a new category inside a block is picked up on its own. This
// pins that, and — just as usefully — pins the three shapes that are NOT
// picked up, so the limits are written down somewhere other than my word.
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

// ── the real file, with the Apps Script globals it declares at load ──
global.SpreadsheetApp   = { openById: () => { throw new Error('not used'); } };
global.PropertiesService = { getScriptProperties: () => ({ getProperty: () => null }) };
global.CacheService      = { getScriptCache: () => ({ get: () => null, put: () => {} }) };
global.Utilities         = { formatDate: () => '' };
global.Session           = { getScriptTimeZone: () => 'Asia/Dubai' };
global.SS_FINANCIAL_     = () => 'x';

// The whole file, not a slice of it: getFinancialData sits at the top and
// safeNum two thousand lines below, and a reader assembled from excerpts is
// not the reader that ships.
eval(fs.readFileSync(path.join(ROOT, 'Dashboard.gs'), 'utf8'));

/** A sheet object of the shape getFinancialData expects. */
const sheetOf = rows => ({
  getSheetByName: n => n === 'Financial cost'
    ? { getDataRange: () => ({ getValues: () => rows }) } : null,
  getSheets: () => [{ getDataRange: () => ({ getValues: () => rows }) }]
});

// Column A as the live sheet has it today, Frozen Meal Wastage included.
// Three value columns: two months and the year total that sits beside them.
const HDR = ['', 'Sep 26', 'Oct 26', '2026'];
const SHEET = [
  HDR,
  ['Monthly Revenue',    10981978.87, 10946925.17, 79914185.78],
  ['Monthly Revenue ($)', 2992364.81,  2982813.40, 0],
  ['Monthly Deliveries',      128189,      126534, 1041976],
  ['DPD',                       5827,        5752, 0],
  ['Growth %',                 0.2805,     -0.0129, 0],
  ['Food Cost %',              0.1984,      0.1964, 0],
  ['Wastages',                    '',          '', ''],
  ['Ingredient Wastage',     9893.19,        5590, 72925],
  ['Component Wastage',     41004.83,       46691, 365209],
  ['Cancelled Deliveries',  13241.97,       10024, 115674],
  ['Extra Meal Wastage',    14576.16,       10442, 128633],
  ['Cafe Wastage',             14956,       17748, 159865],
  ['Kids Wastage',                 0,           0, 40616],
  ['Undelivered Meals',            0,           0, 25829],
  ['Custom Meals Wastage',         0,           0, 0],
  ['B2B Wastage',                  0,           0, 4442],
  ['Marketplace Wastage',      807.5,           0, 5085],
  ['Frozen Meal Wastage',    1895.56,        1591, 7121],      // ← the new one
  ['Total Wastage & Spoiled Items', 96375.21, 92086, 925398],
  ['', '', '', ''],
  ['Other Food Cost', '', '', ''],
  ['Staff Meal Cost',        56038.30,       59932, 528534],
  ['CX UAE Request Cost',         483,         313, 3861],
  ['Calo Cafe Food Cost',       61401,       70391, 444777],
  ['Total Other Food Cost',  117922.3,      130636, 977172],
];

const fin = getFinancialData(sheetOf(SHEET));
const cats = fin.wastage.map(w => w.cat);

// ── the row that was just added ─────────────────────────────
t('the new row is read with no change to the script',
  cats.indexOf('Frozen Meal Wastage') >= 0, true);
t('with its own figures, month by month',
  fin.wastage.find(w => w.cat === 'Frozen Meal Wastage').vals,
  { 'Sep 2026': 1895.56, 'Oct 2026': 1591 });
t('and in the place the sheet puts it — last before the total',
  cats[cats.length - 1], 'Frozen Meal Wastage');
t('every wastage line comes through', cats.length, 11);
t('the other block is unaffected', fin.other.map(o => o.cat),
  ['Staff Meal Cost', 'CX UAE Request Cost', 'Calo Cafe Food Cost']);

// ── a year column is not a month ────────────────────────────
t('only real months become columns', fin.months, ['Sep 2026', 'Oct 2026']);
t('so the 2026 year total is not counted as a thirteenth month',
  Object.keys(fin.wastage[0].vals), ['Sep 2026', 'Oct 2026']);

// ── the general case: any new row inside a block ────────────
{
  const rows = SHEET.map(r => r.slice());
  rows.splice(10, 0, ['Packaging Wastage', 111, 222, 333]);   // mid-block
  const f = getFinancialData(sheetOf(rows));
  t('a row added in the middle of the block appears too',
    f.wastage.map(w => w.cat).indexOf('Packaging Wastage'), 2);
  t('and does not displace the others', f.wastage.length, 12);
}
{
  const rows = SHEET.map(r => r.slice());
  rows.splice(24, 0, ['Packaging Cost', 10, 20, 30]);          // in Other
  const f = getFinancialData(sheetOf(rows));
  t('the same holds for the Other Food Cost block',
    f.other.map(o => o.cat).indexOf('Packaging Cost'), 2);
}

// ── where it stops working, which is the useful part ────────
{
  // A label beginning "Total" closes whichever block is open, so a subtotal
  // dropped into the middle of one silently truncates it.
  const rows = SHEET.map(r => r.slice());
  rows.splice(14, 0, ['Total Perishables', 1, 2, 3]);
  const f = getFinancialData(sheetOf(rows));
  t('a row starting "Total" closes the block and drops what follows',
    f.wastage.length, 6);
}
{
  // Below the Other total is outside every block.
  //
  // "Total Other Food Cost" contains "other food cost", so it used to match
  // the line that OPENS the block before reaching the one that closes it —
  // re-opening the section it ends and sweeping everything below into Other.
  // The live sheet closes that block with "Total Wastage & Spoiled Items" and
  // so never hit it; renaming that one row would have been enough.
  const rows = SHEET.map(r => r.slice());
  rows.push(['Packaging Cost', 10, 20, 30]);
  const f = getFinancialData(sheetOf(rows));
  t('a row below the last total is in no block, so it is ignored',
    f.other.map(o => o.cat).indexOf('Packaging Cost'), -1);
  t('and the total itself did not re-open the block',
    f.other.map(o => o.cat), ['Staff Meal Cost', 'CX UAE Request Cost', 'Calo Cafe Food Cost']);
}
{
  // The live sheet's own shape: Other closed by the wastage-worded total.
  // This is the arrangement that is actually deployed, so it is pinned too.
  const rows = SHEET.map(r => r.slice());
  rows[rows.length - 1] = ['Total Wastage & Spoiled Items', 117922.3, 130636, 977172];
  rows.push(['Something After', 10, 20, 30]);
  const f = getFinancialData(sheetOf(rows));
  t('the sheet as it really is: Other still reads correctly',
    f.other.map(o => o.cat), ['Staff Meal Cost', 'CX UAE Request Cost', 'Calo Cafe Food Cost']);
  t('and still closes at its total',
    f.other.map(o => o.cat).indexOf('Something After'), -1);
}
{
  // A new headline metric is not a category; only known labels map to KPIs.
  const rows = SHEET.map(r => r.slice());
  rows.splice(6, 0, ['Average Order Value', 55, 56, 0]);
  const f = getFinancialData(sheetOf(rows));
  t('a new KPI above the blocks needs code — it is in neither list',
    [f.wastage.map(w => w.cat).indexOf('Average Order Value'),
     f.other.map(o => o.cat).indexOf('Average Order Value')], [-1, -1]);
  t('and the rows around it still read correctly',
    f.kpis.revenue['Sep 2026'], 10981978.87);
}
{
  // Two rows with one name are one line, added together rather than the
  // second being thrown away.
  const rows = SHEET.map(r => r.slice());
  rows.splice(10, 0, ['Ingredient Wastage', 100, 200, 300]);
  const f = getFinancialData(sheetOf(rows));
  t('a repeated category is summed, not dropped',
    f.wastage.find(w => w.cat === 'Ingredient Wastage').vals['Sep 2026'],
    9893.19 + 100);
}

console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
