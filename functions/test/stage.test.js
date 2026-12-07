// 客戶生命週期 → 客戶狀態
const test = require("node:test");
const assert = require("node:assert/strict");
const { statusFromStage, isReturningCustomer } = require("../src/stage");

test("statusFromStage：初次接觸、需求確認是新客戶；決策中是追蹤中；成交是已成交", () => {
  for (const returning of [false, true]) {
    assert.equal(statusFromStage("初次接觸", { returning }), "new");
    assert.equal(statusFromStage("需求確認", { returning }), "new");
    assert.equal(statusFromStage("決策中", { returning }), "following");
    assert.equal(statusFromStage("成交", { returning }), "won");
    assert.equal(statusFromStage("流失", { returning }), null);
  }
  assert.equal(statusFromStage(null), null);
});

test("statusFromStage：報價中看是第幾次來（第一次是新客戶，之前來過是追蹤中）", () => {
  assert.equal(statusFromStage("報價中"), "new");
  assert.equal(statusFromStage("報價中", { returning: false }), "new");
  assert.equal(statusFromStage("報價中", { returning: true }), "following");
});

test("isReturningCustomer：有其他分析過的對話才算來過；重試同一段不算", () => {
  // 新客戶先錄音 / 剛建檔：沒有其他對話
  assert.equal(isReturningCustomer(null, 0), false);
  assert.equal(isReturningCustomer({ name: "新客戶 12/07 19:40", lifecycleStage: null }, 0), false);
  // 同一段對話重試：上次分析已寫入 latestAnalysis 和 lifecycleStage，但沒有「其他」對話
  assert.equal(isReturningCustomer({ lifecycleStage: "報價中", latestAnalysis: { conversationId: "a" } }, 0), false);
  // 之前有分析過別的對話
  assert.equal(isReturningCustomer({ lifecycleStage: "需求確認", latestAnalysis: { conversationId: "a" } }, 1), true);
  // 示範資料：生命週期已超過初次接觸、沒有分析紀錄 → 來過
  assert.equal(isReturningCustomer({ lifecycleStage: "報價中" }, 0), true);
  // 示範資料的陳怡君：初次接觸、還沒錄過音 → 第一次
  assert.equal(isReturningCustomer({ name: "陳怡君", lifecycleStage: "初次接觸" }, 0), false);
});
