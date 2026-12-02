// Tiny in-memory inventory. Objects: { id, name, qty }.
export function createInventory(items = []) {
  return { items: [...items] };
}

/** Total number of units across all items. (Bug: should sum qty, not count items.) */
export function totalUnits(inventory) {
  return inventory.items.length;
}

/** Find an item by id. */
export function findItem(inventory, id) {
  return inventory.items.find((item) => item.id === id) ?? null;
}

/** Add stock to an existing item; creates it when missing. Returns the updated item. */
export function addStock(inventory, id, name, qty) {
  const existing = findItem(inventory, id);
  if (existing) {
    existing.qty += qty;
    return existing;
  }
  const created = { id, name, qty };
  inventory.items.push(created);
  return created;
}
