import assert from "node:assert/strict";
import test from "node:test";
import { groupOverviewCustomers } from "./customerSorting.ts";

test("each store account keeps its own date and count even with old shared identity tags", () => {
  const rows = [
    { id: 1, customer_name: "Customer", store: "FAIRE", _identity_group: "person-1", reach_out_count: 3, reach_out_unverified_count: 2, last_reach_out_at: "2026-10-03T12:00:00Z" },
    { id: 2, customer_name: "Customer", store: "KOS", _identity_group: "person-1", reach_out_count: 1, reach_out_unverified_count: 2, last_reach_out_at: "2026-09-12T12:00:00Z" },
    { id: 3, customer_name: "Customer", store: "WDO", _identity_group: "person-2", reach_out_count: 0, reach_out_unverified_count: 2 },
  ];
  const grouped = groupOverviewCustomers(rows);
  assert.equal(grouped.length, 3);
  assert.deepEqual(grouped.map(row => [row.id, row.reach_out_count, row.reach_out_unverified_count]), [[1, 3, 2], [2, 1, 2], [3, 0, 2]]);
  assert.deepEqual(grouped.map(row => row.last_reach_out_at), ["2026-10-03T12:00:00.000Z", "2026-09-12T12:00:00.000Z", null]);
  const refreshed = rows.map(row => row.id === 2 ? { ...row, reach_out_count: 2, last_reach_out_at: "2026-11-12T12:00:00Z" } : row);
  assert.deepEqual(groupOverviewCustomers(refreshed).map(row => row.reach_out_count), [3, 2, 0]);
});

test("matching names and email addresses do not combine store accounts", () => {
  const rows = [
    { id: 1, store: "FAIRE", customer_name: "Customer", customer_email: "same@example.test", frequency: "2" },
    { id: 2, store: "KOS", customer_name: "Customer", customer_email: "same@example.test", frequency: "3" },
    { id: 3, store: "KOS", customer_name: "Customer", customer_email: "same@example.test", frequency: "1" },
  ];
  const accounts = groupOverviewCustomers(rows);
  assert.equal(accounts.length, 3);
  assert.deepEqual(accounts.map(row => [row.id, row.store, row.frequency]), [[1, "FAIRE", 2], [2, "KOS", 3], [3, "KOS", 1]]);
  assert.ok(accounts.every(row => !row._merged));
});
