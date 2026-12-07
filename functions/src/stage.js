// 客戶生命週期 → 客戶狀態
//
// 初次接觸、需求確認 → 新客戶（new）：剛認識，還在了解需求
// 報價中             → 第一次對話：新客戶（第一次來就問價格、優惠很常見，不代表會買）
//                      之前來過：追蹤中（拿過報價又回來談，就是業務該追的客戶）
// 決策中             → 追蹤中（following）
// 成交               → 已成交（won）：客戶要明確說出下訂、簽約或付訂金，第一次來也可以
// 流失或判斷不出來   → null（維持原本的狀態）
//
// 各階段的判斷標準寫在 gemini.js 的 prompt

function statusFromStage(stage, { returning = false } = {}) {
  if (stage === "初次接觸" || stage === "需求確認") return "new";
  if (stage === "報價中") return returning ? "following" : "new";
  if (stage === "決策中") return "following";
  if (stage === "成交") return "won";
  return null;
}

/**
 * 這位客戶之前是否來過（有「這次以外」分析過的對話）
 * - otherAnalyzedCount：這位客戶除了這次對話以外，已分析過的對話筆數
 * - 示範資料或舊資料可能沒有對話紀錄，但已經有生命週期，也算來過
 * - 同一段對話重新分析（重試）不算：呼叫端計算 otherAnalyzedCount 時要排除這次的對話
 */
function isReturningCustomer(customer, otherAnalyzedCount = 0) {
  if (otherAnalyzedCount > 0) return true;
  if (!customer) return false;
  // 示範資料或舊資料：沒有分析紀錄，但生命週期已經超過「初次接觸」
  // （示範資料的陳怡君是「初次接觸」、還沒錄過音，第一次錄音仍算第一次）
  return Boolean(customer.lifecycleStage && customer.lifecycleStage !== "初次接觸" && !customer.latestAnalysis);
}

module.exports = { statusFromStage, isReturningCustomer };
