# Stockroom

A stock manager for a small shop. It runs in the browser on a phone or a computer, with no install, no account and no server.

## Open it

Open `index.html` in a modern browser, or use the GitHub Pages address. Your data is saved only in this browser on this device.

## What it does

- **Home:** what needs attention today (out of stock, low stock), sales today, stock value at cost.
- **Products:** search, filter and sort. Each row has Sell and Restock buttons with a quantity stepper. Add, edit, archive or delete products. Optional photo, shrunk in the browser to about 320px.
- **Sizes:** a product can have sizes or variants (for example shoe sizes), each with its own stock.
- **Quick sale:** after Sell, one tap marks it as cash or M-Pesa, and Undo takes it back.
- **Record:** the form shows only the boxes that fit what happened. Sale (price sold at, cash or M-Pesa as a label only), restock (unit cost), return, damage or loss, and stock count. Stock never goes below zero. Undo reverses the latest movement. History filters by product, type and dates.
- **Reports:** for a chosen period: units sold, sales, cash and M-Pesa totals, gross profit (cost recorded at the time of sale), best sellers (SVG bar chart with a table), slow stock, stock value at cost.
- **Reorder list:** grouped by supplier, with a copy-as-text button.
- **Stock count:** enter what is on the shelf, and only changed numbers are saved.
- **Data:** backup file (save and restore), CSV export and import (preview and validation first, spreadsheet formulas are neutralised on export), sample shop that can be removed in one step.
- Light and dark theme, from the system setting or the toggle.

Money is stored in whole cents, so there is no floating point drift.

## Data

- Storage key: `stockroom-v2` in localStorage.
- The old `stockroom-inventory-v1` key is read once when there is no v2 data yet. It is converted and kept untouched. Old sales have no recorded price or cost, so profit skips them.
- If saved data cannot be read, a copy is kept under a `stockroom-v2-unreadable-...` key and the shop starts empty.
- Remind yourself to save a backup file at least once a week (the app reminds you after 7 days).

## Test

The logic is in `stockroom-core.js` (no DOM) and is tested with Node's built-in test runner:

```
node --test tests/
```

For example, in Docker without installing anything:

```
docker run --rm --network none -v "<folder>:/a:ro" -w /a node:24-alpine node --test tests/
```

The screens are not covered by the tests. Check them in a browser at 360px wide and at desktop width.
