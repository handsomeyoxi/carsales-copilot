// E 組負責的 AI 功能：即時推薦、對話後分析、報價單訊息
// 呼叫 Gemini 統一走 ai.js 的 askGemini（JSON 模式＋自動重試），這裡只負責 prompt 和整理結果。
// AI 有時會少回欄位，所以每個結果都經過 normalize，確保後面的程式和前端拿到完整的格式。
const { askGemini } = require("./ai");

const STAGES = ["初次接觸", "需求確認", "報價中", "決策中", "成交", "流失"];
const PRIORITIES = ["high", "medium", "low"];

// ---------- 小工具：把 AI 回傳的值整理成固定型別 ----------

function asString(value, fallback = null) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function asStringArray(value) {
  return Array.isArray(value) ? value.map((v) => asString(v)).filter(Boolean) : [];
}

function asInt(value, { min, max, fallback }) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function levelOf(percentage) {
  if (percentage === null) return null;
  return percentage >= 70 ? "高" : percentage >= 40 ? "中" : "低";
}

// 送給 AI 的車款資料：保留車款本身的欄位（features、usage、price 等），拿掉時間戳之類 AI 用不到的欄位
function carsForPrompt(cars) {
  // 照片、來源等欄位對 AI 沒用，不放進 prompt（省 token）
  // eslint-disable-next-line no-unused-vars
  return cars.map(({ createdAt, updatedAt, image, imageCheckedAt, source, ...car }) => ({
    ...car,
    car_id: car.car_id || car.id,
  }));
}

// ---------- 功能一：對話中即時推薦 ----------

function normalizeRealtime(raw, cars) {
  const r = raw && typeof raw === "object" ? raw : {};
  const needs = r.customer_needs || {};
  const validIds = new Set(cars.map((c) => c.car_id || c.id));

  return {
    customer_needs: {
      budget: asString(needs.budget),
      usage: asString(needs.usage),
      preferences: asStringArray(needs.preferences),
    },
    // 只保留真的在車款清單裡的車，避免 AI 推薦別家品牌或不存在的車
    recommended_cars: (Array.isArray(r.recommended_cars) ? r.recommended_cars : [])
      .filter((c) => c && validIds.has(c.car_id))
      .map((c) => ({
        car_id: c.car_id,
        car_name: asString(c.car_name, ""),
        reason: asString(c.reason, ""),
        key_selling_point: asString(c.key_selling_point, ""),
      })),
    suggested_scripts: asStringArray(r.suggested_scripts),
    objection_handler: asString(r.objection_handler),
  };
}

async function analyzeConversation(conversationText, carInventory, brand) {
  const brandLine = brand
    ? `業務員代理的品牌是「${brand}」，只能推薦下面清單裡的 ${brand} 車款，不可以推薦其他品牌。`
    : "只能推薦下面清單裡的車款。";

  const prompt = `
你是一位資深汽車銷售顧問 AI，正在即時輔助業務員與客戶的對話。
${brandLine}

【目前對話內容】
${conversationText}

【可推薦的車款】
${JSON.stringify(carsForPrompt(carInventory), null, 2)}

【規則】
1. car_id 必須是上面清單裡的 car_id；清單是空的或沒有合適的車時，recommended_cars 回傳 []。
2. 客戶沒提到的需求填 null（陣列填 []），不可以猜測。
3. 全部使用繁體中文。

請回傳以下 JSON 格式（只回傳純 JSON）：
{
  "customer_needs": {
    "budget": "客戶預算（若未提及填 null）",
    "usage": "用途（通勤、家庭、商務等，若未提及填 null）",
    "preferences": ["偏好列表，例如：省油、空間大、外觀運動"]
  },
  "recommended_cars": [
    {
      "car_id": "車款 ID",
      "car_name": "車款名稱",
      "reason": "推薦理由（30字內，針對客戶需求說明）",
      "key_selling_point": "針對這位客戶最有力的賣點（一句話）"
    }
  ],
  "suggested_scripts": [
    "建議業務員說的話（自然、不生硬，像真人在說）",
    "備用說法"
  ],
  "objection_handler": "若客戶有猶豫，建議業務員怎麼回應（若無猶豫則填 null）"
}
`.trim();

  const raw = await askGemini(prompt, { temperature: 0.4 });
  return normalizeRealtime(raw, carInventory);
}

// ---------- 功能二：對話結束後分析 ----------

function normalizeCompetitor(raw) {
  if (!raw || typeof raw !== "object") return null;
  const ourCar = asString(raw.our_car);
  const rivalCar = asString(raw.rival_car);
  // 對話沒提到對手車時 AI 應該回 null；兩台車都沒有就視為沒有比較
  if (!ourCar && !rivalCar) return null;
  return {
    our_car: ourCar,
    rival_car: rivalCar,
    our_strengths: asStringArray(raw.our_strengths),
    rival_strengths: asStringArray(raw.rival_strengths),
    pitch: asString(raw.pitch),
  };
}

// 芷璇新增：推薦自家車款 × 對手車款的比較
// rival_cars：客戶提到的對手排前面（source: mentioned），其餘是 AI 依需求挑的同級車（similar），最多 3 台
// recommended_cars：只保留自家車款清單裡的車（避免 AI 推薦別家或不存在的車），最多 3 台，第一台是最適合的
//   每台都附上跟每個對手的比較 comparisons
const MAX_CARS = 3;

function uniqueBy(list, keyOf) {
  const seen = new Set();
  return list.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeComparison(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  return {
    rival_car: asString(p.rival_car),
    our_pros: asStringArray(p.our_pros),
    our_cons: asStringArray(p.our_cons),
    rival_pros: asStringArray(p.rival_pros),
    rival_cons: asStringArray(p.rival_cons),
    pitch: asString(p.pitch),
    rebuttal: asString(p.rebuttal),
  };
}

// interestedCars：對話摘要裡客戶有興趣的車款，AI 沒推薦車時用來挑保底的那台
function normalizeRecommendations(r, cars = [], interestedCars = []) {
  const carById = new Map(cars.map((c) => [c.car_id || c.id, c]));
  const nameKey = (name) => String(name).replace(/\s+/g, "").toLowerCase();

  let rivals = uniqueBy(
    (Array.isArray(r.rival_cars) ? r.rival_cars : [])
      .map((x) => (typeof x === "string" ? { name: x } : x || {}))
      .map((x) => ({ name: asString(x.name), source: x.source === "mentioned" ? "mentioned" : "similar" }))
      .filter((x) => x.name),
    (x) => nameKey(x.name)
  );
  // 客戶提到的排前面
  rivals = [...rivals.filter((x) => x.source === "mentioned"), ...rivals.filter((x) => x.source !== "mentioned")].slice(
    0,
    MAX_CARS
  );
  const rivalKeys = new Set(rivals.map((x) => nameKey(x.name)));

  // AI 偶爾會把 car_id 寫成車名（例如 "BMW X5"），用車名再對一次，對得上就換回正確的 car_id
  const carByName = new Map(cars.filter((c) => c.name).map((c) => [nameKey(c.name), c.car_id || c.id]));
  const resolveId = (c) => {
    if (!c) return null;
    if (carById.has(c.car_id)) return c.car_id;
    for (const v of [c.car_id, c.car_name]) {
      if (typeof v === "string" && carByName.has(nameKey(v))) return carByName.get(nameKey(v));
    }
    return null;
  };
  let picked = (Array.isArray(r.recommended_cars) ? r.recommended_cars : [])
    .map((c) => ({ ...c, car_id: resolveId(c) }))
    .filter((c) => c.car_id);

  // 保底：自家車款清單不是空的，至少推薦 1 台（規則 5）
  // AI 還是沒推的話，用客戶有興趣的車款對自家清單；對不到就推清單第一台，reason 註明需求資訊較少
  if (picked.length === 0 && cars.length > 0) {
    const interested = asStringArray(interestedCars).map(nameKey);
    const hit = cars.find((c) => c.name && interested.some((k) => k.includes(nameKey(c.name)) || nameKey(c.name).includes(k)));
    const car = hit || cars[0];
    picked = [
      {
        car_id: car.car_id || car.id,
        car_name: car.name,
        reason: hit ? "客戶有興趣的車款" : "需求資訊較少，先推薦熱門車款",
        matched_needs: [],
      },
    ];
  }

  const recommended = uniqueBy(picked, (c) => c.car_id)
    .slice(0, MAX_CARS)
    .map((c) => {
      const car = carById.get(c.car_id);
      return {
        car_id: c.car_id,
        car_name: asString(c.car_name) || car.name || c.car_id,
        reason: asString(c.reason),
        matched_needs: asStringArray(c.matched_needs),
        versus_summary: asString(c.versus_summary),
        // 只留跟清單裡的對手的比較，同一個對手只留一次
        comparisons: uniqueBy(
          (Array.isArray(c.comparisons) ? c.comparisons : [])
            .map(normalizeComparison)
            .filter((p) => p.rival_car && rivalKeys.has(nameKey(p.rival_car))),
          (p) => nameKey(p.rival_car)
        ),
      };
    });

  return { recommended_cars: recommended, rival_cars: rivals };
}

// 舊格式 competitor_comparison（一台對一台）：從新的比較裡取「最適合的車 vs 第一個對手」，給還在讀舊欄位的地方用
function legacyCompetitor(recommended) {
  const first = recommended[0];
  const pair = first && first.comparisons[0];
  if (!pair) return null;
  return {
    our_car: first.car_name,
    rival_car: pair.rival_car,
    our_strengths: pair.our_pros,
    rival_strengths: pair.rival_pros,
    pitch: pair.pitch,
  };
}

function normalizeAfterAnalysis(raw, cars = []) {
  const r = raw && typeof raw === "object" ? raw : {};
  const summary = r.summary || {};
  const recs = normalizeRecommendations(r, cars, summary.interested_cars);
  const followUp = r.follow_up || {};
  const stage = r.lifecycle_stage || {};
  const prob = r.close_probability || {};

  const percentage = asInt(prob.percentage, { min: 0, max: 100, fallback: null });

  return {
    summary: {
      customer_name: asString(summary.customer_name),
      key_points: asStringArray(summary.key_points),
      interested_cars: asStringArray(summary.interested_cars),
      concerns: asStringArray(summary.concerns),
    },
    todos: (Array.isArray(r.todos) ? r.todos : [])
      .filter((t) => t && asString(t.task))
      .map((t) => ({
        task: asString(t.task),
        priority: PRIORITIES.includes(t.priority) ? t.priority : "medium",
        due_in_days: asInt(t.due_in_days, { min: 0, max: 60, fallback: 3 }),
        due_date_suggestion: asString(t.due_date_suggestion, "3天內"),
      })),
    follow_up: {
      suggested_date: asInt(followUp.suggested_date, { min: 0, max: 60, fallback: 3 }),
      suggested_date_reason: asString(followUp.suggested_date_reason),
      follow_up_script: asString(followUp.follow_up_script),
    },
    lifecycle_stage: {
      // 不在清單裡的階段一律當作 null，避免存進奇怪的值
      stage: STAGES.includes(stage.stage) ? stage.stage : null,
      stage_reason: asString(stage.stage_reason),
      next_action: asString(stage.next_action),
    },
    close_probability: {
      percentage,
      level: ["高", "中", "低"].includes(prob.level) ? prob.level : levelOf(percentage),
      why: asString(prob.why),
      positive_signals: asStringArray(prob.positive_signals),
      risk_signals: asStringArray(prob.risk_signals),
      suggestion: asString(prob.suggestion),
    },
    ...recs,
    competitor_comparison: legacyCompetitor(recs.recommended_cars) || normalizeCompetitor(r.competitor_comparison),
  };
}

async function analyzeAfterConversation(conversationText, customerHistory, { today, brand, carInventory = [] } = {}) {
  const prompt = `
你是一位資深汽車銷售顧問 AI，請分析以下業務員與客戶的完整對話紀錄。

【今天日期】
${today}

【業務員代理的品牌】
${brand || "未設定"}

【自家品牌車款】
${JSON.stringify(carsForPrompt(carInventory), null, 2)}

【完整對話紀錄】
${conversationText}

【客戶歷史紀錄（若有）】
${customerHistory ? JSON.stringify(customerHistory, null, 2) : "無歷史紀錄，此為首次接觸"}

【規則】
1. 只能根據對話與歷史紀錄判斷，不可以捏造客戶沒說過的事；資料不足的欄位填 null（陣列填 []）。
   例外：recommended_cars 和 rival_cars 是給業務員的建議，不是客戶說過的話，依規則 5、6 一定要給。
2. todos 的 due_in_days 是「從今天算起幾天內要完成」的整數（今天要做填 0）。
3. lifecycle_stage.stage 只能是：${STAGES.join(" / ")}，依下面的標準判斷：
   - 初次接觸：剛來店或剛認識，需求還不清楚
   - 需求確認：客戶已經說出具體需求（車款、車型、用途、預算等）；客戶說出預算、問大概多少錢或價位區間，都還算需求確認
   - 報價中：業務已經給出具體報價（車型＋配備＋優惠後的價格），或客戶要求正式報價單、開始談折扣、貸款或分期方案；只有提到預算或問價位不算報價中
   - 決策中：試乘或報價後，正在跟家人商量、比較最後幾台，或說「考慮一下」
   - 成交：客戶明確說要下訂、簽約或付訂金（第一次來店也可以）；沒有明確講就不能判成交
   - 流失：客戶明確表示不買、已經買了別家，或長期失聯
4. close_probability.why 用一句話說明為什麼是這個機率，要同時講加分和扣分的原因。
5. recommended_cars：從【自家品牌車款】挑 1～3 台最適合的車，最適合的放第一台。
   只要【自家品牌車款】不是空的，就「至少推薦 1 台」，不可以回傳 []；清單是空的才回傳 []。
   car_id 必須照抄清單裡的 car_id，不可以推薦清單以外的車或其他品牌。
   - 客戶指定了自家的某一款車：那台放第一台，其他台依需求補充。
   - 客戶指定了別家某一款車：推薦自家同級的車。
   - 客戶沒指定車款：依對話中的需求（人數、乘坐舒適、預算、用途等）挑。
   - 需求很少、判斷不出來：推薦清單裡最熱門、最多人買的那台，reason 開頭註明「需求資訊較少」。
   reason 說明為什麼適合這位客戶（30字內），
   matched_needs 列出對應到客戶的哪些需求（例如：大台一點、預算 400 萬、同級 GLE、後座舒適）；沒有就填 []。
6. rival_cars：客戶可能會考慮的其他品牌車款，1～3 台，不可以回傳 []，不可以是業務員自家品牌的車。
   - 客戶在對話中提到的別家車放前面，source 填 "mentioned"。
   - 客戶沒提到別家車（或提到的不滿 1 台）：依 recommended_cars 第一台的級距（車型、價位、用途），
     挑 1～2 台同級的其他品牌熱門車款，source 填 "similar"。例如 BMW X5 的同級車是 Mercedes-Benz GLE、Audi Q7、Volvo XC90。
   - name 要寫「品牌＋車款」，例如 Mercedes-Benz GLE。
7. 每一台 recommended_cars 都要有 comparisons，跟 rival_cars 裡的每一台各比一次（rival_car 要跟 rival_cars 的 name 一樣）：
   - our_pros／our_cons／rival_pros／rival_cons：各 1～3 點，每點 20 字內，要具體（配備、空間、價格、油耗、保養等），
     缺點也要老實寫，業務才知道要怎麼應對；不確定的價格或規格不要寫出確切數字。
   - pitch：業務員可以直接說的一句話，先肯定對手的優點，再用對手的缺點帶出自家的優點，口氣客觀，不貶低對手。
   - rebuttal：客戶問到自家這台車的缺點時，業務員可以怎麼回應（一句話）。
   versus_summary：一句話總結這台自家車對上所有對手的整體表現。
8. 全部使用繁體中文。

請回傳以下 JSON 格式（只回傳純 JSON）：
{
  "summary": {
    "customer_name": "客戶姓名（若有提及）",
    "key_points": ["對話重點整理，條列式，3-5點"],
    "interested_cars": ["客戶感興趣的車款"],
    "concerns": ["客戶的顧慮或問題"]
  },
  "todos": [
    {
      "task": "待辦事項內容",
      "priority": "high / medium / low",
      "due_in_days": 3,
      "due_date_suggestion": "建議完成時間的文字說法（例如：3天內、本週內）"
    }
  ],
  "follow_up": {
    "suggested_date": 3,
    "suggested_date_reason": "為什麼這個時間點回訪",
    "follow_up_script": "回訪時建議說的開場白"
  },
  "lifecycle_stage": {
    "stage": "${STAGES.join(" / ")}",
    "stage_reason": "判斷理由（30字內）",
    "next_action": "建議業務員下一步做什麼"
  },
  "close_probability": {
    "percentage": 75,
    "level": "高 / 中 / 低",
    "why": "為什麼是這個機率（一句話，含加分與扣分原因）",
    "positive_signals": ["有利成交的信號"],
    "risk_signals": ["可能流失的風險信號"],
    "suggestion": "提升成交機率的建議"
  },
  "rival_cars": [
    { "name": "對手車款名稱（含品牌，例如 Benz GLE）", "source": "mentioned / similar" }
  ],
  "recommended_cars": [
    {
      "car_id": "自家車款清單裡的 car_id",
      "car_name": "車款名稱",
      "reason": "為什麼適合這位客戶（30字內）",
      "matched_needs": ["對應到的客戶需求"],
      "versus_summary": "這台對上所有對手的一句話總結",
      "comparisons": [
        {
          "rival_car": "對手車款名稱（跟 rival_cars 的 name 一樣）",
          "our_pros": ["自家車的優點"],
          "our_cons": ["自家車的缺點"],
          "rival_pros": ["對手車的優點"],
          "rival_cons": ["對手車的缺點"],
          "pitch": "怎麼比：業務員可以直接說的一句話",
          "rebuttal": "客戶問到自家車缺點時怎麼回應"
        }
      ]
    }
  ]
}
`.trim();

  const raw = await askGemini(prompt);
  return normalizeAfterAnalysis(raw, carInventory);
}

// ---------- 功能三：報價單 ----------
// 定價、選配、折扣、售價由 index.js 依 cars 資料計算，AI 只負責寫給客戶的文字，不碰任何數字

async function generateQuotation(customerInfo, selectedCar, pricing, conversationText) {
  const prompt = `
你是一位專業汽車銷售顧問 AI，業務員要寄一份報價單給客戶，請幫忙寫報價單上的文字。

【客戶資訊】
${JSON.stringify(
  {
    name: customerInfo.name || null,
    needs: customerInfo.needs || null,
    concerns: customerInfo.concerns || [],
  },
  null,
  2
)}

【車款】
${JSON.stringify({ brand: selectedCar.brand || null, name: selectedCar.name || null, type: selectedCar.type || null }, null, 2)}

【報價內容（已由系統計算，單位：新台幣元）】
${JSON.stringify(pricing, null, 2)}

【對話中提及的特殊需求或備注】
${conversationText || "無"}

【規則】
1. 不要在文字中自己算或改任何金額；需要提到金額時，只能使用上面報價內容裡的數字。
2. notes 只寫和這位客戶有關的備注（例如交車時間、客戶在意的配備），沒有就回傳 []。
3. 全部使用繁體中文。

請回傳以下 JSON 格式（只回傳純 JSON）：
{
  "notes": ["備注事項"],
  "salesperson_message": "業務員給客戶的個人化訊息（50字內，溫暖自然）"
}
`.trim();

  const raw = (await askGemini(prompt, { temperature: 0.6 })) || {};
  return {
    notes: asStringArray(raw.notes),
    salesperson_message: asString(raw.salesperson_message, ""),
  };
}

module.exports = {
  STAGES,
  analyzeConversation,
  analyzeAfterConversation,
  generateQuotation,
  // 匯出給測試用
  normalizeAfterAnalysis,
  normalizeRealtime,
  normalizeRecommendations,
};
