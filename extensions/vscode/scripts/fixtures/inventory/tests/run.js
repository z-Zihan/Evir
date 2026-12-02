import { createInventory, totalUnits, addStock } from "../src/inventory.js";

const inv = createInventory([
  { id: "a", name: "Apple", qty: 3 },
  { id: "b", name: "Banana", qty: 5 },
]);
addStock(inv, "a", "Apple", 2);

const total = totalUnits(inv);
console.log("total units:", total);
if (total !== 10) {
  console.error("FAIL: expected 10 units, got", total);
  process.exit(1);
}
console.log("OK");
