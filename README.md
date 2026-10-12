# Stockroom — Inventory Management System

A local-first stock manager for products, deliveries/restocks, sales, and reorder thresholds. Product and movement records persist in this browser’s local storage. Sales cannot exceed stock; SKUs are case-insensitively unique; quantities must be whole numbers, with positive movement quantities. Low stock means stock on hand is at or below the reorder threshold. The activity view shows the latest eight transactions.

## Run

Open `index.html` in a modern browser. No server, account, install, or external data source is required. Data stays in this device/browser; clearing site data resets it. Browser storage is not a shared or backed-up database.

## Practical validation

1. Add `Ceramic mug`, SKU `MUG-01`, starting stock 2, reorder at 3; check its alert and low-stock count.
2. Record a delivery of 5 and verify stock becomes 7 and the alert clears.
3. Record a sale of 3 and verify stock becomes 4 and activity includes both movements.
4. Try selling 50; confirm an explanatory error and unchanged stock.
5. Try a duplicate SKU with different casing, or fractional/zero movement quantities; each is rejected.
6. Reload and verify catalog, quantities, alerts, and activity are retained.
