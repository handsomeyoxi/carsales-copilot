// 標籤的共用邏輯（原本寫在 index.js，搬出來是為了可以單獨測試：這個檔不需要 Firebase 也能載入）
// - normalizeInsight：整理 analyzeInsight 的 AI 回傳，類別一定在 tagCategories.js 的清單裡
// - mergeTags：新舊標籤合併（預算等單一答案類別以最新談話為準，並記下舊值）
// - hardNeedsToNeeds：硬需求標籤 → 前端客戶頁用的 needs 格式
const {
  HARD_NEED_CATEGORIES,
  EMOTIONAL_VALUE_CATEGORIES,
  SINGLE_VALUE_CATEGORIES,
} = require("./tagCategories");

const MIN_CONFIDENCE = 40; // prompt 規定低於 40 不輸出，這裡再擋一次

function asText(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

// AI 偶爾回 0~1 的小數，統一換成 0~100 的整數
function asConfidence(value) {
  let n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n > 0 && n <= 1) n *= 100;
  return Math.min(100, Math.max(0, Math.round(n)));
}

// 一個標籤：類別不在清單 → 硬需求改成「其他」、情緒價值直接丟掉（情緒價值沒有「其他」）
function normalizeTag(raw, { categories, textField, fallbackCategory }) {
  if (!raw || typeof raw !== "object") return null;
  const text = asText(raw[textField]) || asText(raw.value) || asText(raw.label);
  if (!text) return null;
  const confidence = asConfidence(raw.confidence);
  if (confidence !== null && confidence < MIN_CONFIDENCE) return null;

  let category = asText(raw.category);
  if (!categories.includes(category)) {
    if (!fallbackCategory) return null;
    category = fallbackCategory;
  }
  return {
    category,
    [textField]: text,
    confidence: confidence ?? 50,
    evidence: asText(raw.evidence) || "",
  };
}

// analyzeInsight 的 AI 回傳 → 固定格式
function normalizeInsight(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const emotion = r.emotion && typeof r.emotion === "object" ? r.emotion : null;
  const interest = Math.round(Number(emotion && emotion.interest_level));

  return {
    hard_needs: (Array.isArray(r.hard_needs) ? r.hard_needs : [])
      .map((t) =>
        normalizeTag(t, { categories: HARD_NEED_CATEGORIES, textField: "value", fallbackCategory: "其他" })
      )
      .filter(Boolean),
    emotional_values: (Array.isArray(r.emotional_values) ? r.emotional_values : [])
      .map((t) => normalizeTag(t, { categories: EMOTIONAL_VALUE_CATEGORIES, textField: "label" }))
      .filter(Boolean),
    concerns: (Array.isArray(r.concerns) ? r.concerns : []).map(asText).filter(Boolean),
    emotion: emotion
      ? {
          interest_level: Number.isFinite(interest) ? Math.min(5, Math.max(1, interest)) : null,
          mood: asText(emotion.mood),
          evidence: (Array.isArray(emotion.evidence) ? emotion.evidence : []).map(asText).filter(Boolean),
          empathy_script: asText(emotion.empathy_script),
        }
      : null,
  };
}

// 把這次對話的新標籤併入客戶原有的標籤
// - 只會有一個答案的類別（例如預算）：以最新一次談話為準，新的 AI 標籤直接取代舊的（手動填的也一樣）
//   內容不一樣時，把舊值存在 previous：{ value, source, changedAt }，前端顯示「原本 300 萬 → 11/30 談話改為 150 萬」
//   （芷璇修改：客戶改變想法本身就是重要訊息，業務需要知道）
// - 其他類別：業務員手動加的標籤（source: "manual"）永遠保留；同一類別、同一內容的 AI 標籤用新的取代舊的；新舊都保留
// - AI 這次講的跟手動標籤一模一樣：保留手動標籤（維持已確認）
// - 以前沒有 source 的舊資料，當成 AI 標籤處理
// 比對內容時，這些情況算同一個值（跟前端 summary.js 的 sameText 規則一樣）：
// - 只差空白或大小寫：「150 萬」和「150萬」、「SUV」和「suv」
// - 只差「約、大概、左右」這類修飾詞：「約 400 萬」和「400 萬」
// - 預算的數字一樣：「預算 400 萬左右」和「400萬」、「1,500,000 元」和「150 萬」
const FILLER = /約|大約|大概|差不多|左右|上下|以內|以下|預算|元/g;
function normText(v) {
  return String(v ?? "").replace(/\s+/g, "").toLowerCase().replace(FILLER, "");
}
// 預算抽出數字，統一換算成「萬」：「150 萬」→ 150、「1,500,000 元」→ 150、「150-200 萬」→ 150/200
function budgetKey(v) {
  const text = String(v ?? "").replace(/[,，\s]/g, "");
  const nums = (text.match(/\d+(\.\d+)?/g) || []).map(Number);
  if (nums.length === 0) return "";
  const inWan = /萬/.test(text);
  return nums.map((n) => (!inWan && n >= 10000 ? n / 10000 : n)).join("/");
}
function canon(value, category) {
  if (category === "預算") {
    const key = budgetKey(value);
    if (key) return `#${key}`;
  }
  return normText(value);
}
const sameText = (a, b, category) => canon(a, category) === canon(b, category);

function mergeTags(oldTags, newTags, textField) {
  const keyOf = (t) => `${t.category}|${canon(t[textField], t.category)}`;
  const existing = (Array.isArray(oldTags) ? oldTags : []).filter(Boolean);
  const now = new Date().toISOString();

  const manualKeys = new Set(existing.filter((t) => t.source === "manual").map(keyOf));

  const incoming = (Array.isArray(newTags) ? newTags : [])
    .filter((t) => t && t.category && t[textField])
    .filter((t) => !manualKeys.has(keyOf(t)))
    .map((t) => {
      const tag = { ...t, source: "ai" };
      if (SINGLE_VALUE_CATEGORIES.includes(t.category)) {
        // 舊值：手動的優先，其次是最後一個
        const same = existing.filter((o) => o.category === t.category);
        const old = same.find((o) => o.source === "manual") || same[same.length - 1];
        if (old && !sameText(old[textField], t[textField], t.category)) {
          tag.previous = { value: old[textField], source: old.source || "ai", changedAt: now };
        } else if (old && old.previous) {
          tag.previous = old.previous; // 內容沒變：保留上一次的變化紀錄
        }
      }
      return tag;
    });

  const incomingKeys = new Set(incoming.map(keyOf));
  const replacedCategories = new Set(
    incoming.map((t) => t.category).filter((c) => SINGLE_VALUE_CATEGORIES.includes(c))
  );

  const kept = existing.filter(
    (t) =>
      !replacedCategories.has(t.category) && (t.source === "manual" || !incomingKeys.has(keyOf(t)))
  );

  return [...kept, ...incoming];
}

function mergeStrings(oldList, newList) {
  const all = [...(Array.isArray(oldList) ? oldList : []), ...(Array.isArray(newList) ? newList : [])];
  return [...new Set(all.filter((item) => typeof item === "string" && item.trim() !== ""))];
}

// 從「約 400 萬」「150–170 萬」抓出預算上限（萬元，取最大的數字），跟前端 parseBudgetMax 一樣
function parseBudgetMax(text) {
  const nums = (String(text).replace(/,/g, "").match(/\d+(\.\d+)?/g) || []).map(Number);
  return nums.length ? Math.max(...nums) : null;
}

// 硬需求標籤 → 前端的 needs 格式
// { lookingAt, budget, budgetMax, type, usage, features }
// 同一類別有多個標籤時，手動的優先，其次是最新的（mergeTags 會把新的放在後面）
function hardNeedsToNeeds(hardNeeds) {
  const tags = (Array.isArray(hardNeeds) ? hardNeeds : []).filter(
    (t) => t && typeof t.value === "string" && t.value.trim() !== ""
  );
  const valuesOf = (category) => {
    const list = tags.filter((t) => t.category === category);
    const manual = list.filter((t) => t.source === "manual");
    const others = list.filter((t) => t.source !== "manual").reverse();
    return [...new Set([...manual, ...others].map((t) => t.value.trim()))];
  };

  const budget = valuesOf("預算")[0] || null;
  return {
    lookingAt: valuesOf("車款"),
    budget,
    budgetMax: budget ? parseBudgetMax(budget) : null,
    type: valuesOf("車型")[0] || null,
    usage: valuesOf("用途").join("、") || null,
    features: [...valuesOf("配備"), ...valuesOf("顏色")],
  };
}

// 前端「客戶需求」表單存檔：needs → 手動硬需求標籤（反過來的 hardNeedsToNeeds）
// 業務員在表單上看過、按了儲存，這幾個類別就由業務員決定：
// - 車款、預算、車型、用途、配備、顏色：整個換成表單上的內容，source 都是 manual，之後 AI 不會蓋掉
// - 其他類別（購車時間、付款方式、決策者…）表單沒有，原本的標籤保留
// - 原本就有的同一個標籤，保留 confidence、evidence
const NEEDS_CATEGORIES = ["車款", "預算", "車型", "用途", "配備", "顏色"];

function needsToHardNeeds(needs, existingHardNeeds) {
  const existing = (Array.isArray(existingHardNeeds) ? existingHardNeeds : []).filter(Boolean);
  const n = needs && typeof needs === "object" ? needs : {};
  const now = new Date().toISOString();
  const texts = (value) =>
    (Array.isArray(value) ? value : [value]).map(asText).filter((t) => t && t !== "尚未提及");

  // 表單的 features 裡，原本是「顏色」標籤的維持顏色，其他都算配備
  const colorValues = new Set(existing.filter((t) => t.category === "顏色").map((t) => t.value));
  const wanted = [
    ...texts(n.lookingAt).map((v) => ["車款", v]),
    ...texts(n.budget).slice(0, 1).map((v) => ["預算", v]),
    ...texts(n.type).slice(0, 1).map((v) => ["車型", v]),
    ...texts(n.usage).flatMap((u) => u.split("、")).map(asText).filter(Boolean).map((v) => ["用途", v]),
    ...texts(n.features).map((v) => [colorValues.has(v) ? "顏色" : "配備", v]),
  ];

  const seen = new Set();
  const manualTags = [];
  for (const [category, value] of wanted) {
    const key = `${category}|${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const original = existing.find((t) => t.category === category && t.value === value);
    manualTags.push({ ...(original || {}), category, value, source: "manual", updatedAt: now });
  }

  const others = existing.filter((t) => !NEEDS_CATEGORIES.includes(t.category));
  return [...others, ...manualTags];
}

module.exports = {
  normalizeInsight,
  mergeTags,
  mergeStrings,
  parseBudgetMax,
  hardNeedsToNeeds,
  needsToHardNeeds,
  sameText,
};
