// 查某位客戶的推薦車款／對手車款到底有沒有存進 Firestore（只讀，不會寫任何東西）
//
// 用來分辨「AI 沒推」還是「存檔或顯示有問題」：
//   - customers/{id}.recommendedCars、rivalCars：AI 摘要頁讀的欄位
//   - conversations/{latestConversationId}.analysis：那次 AI 分析原本回傳的結果
//
// 用法（在 Google Cloud Shell 執行，跟 seed-production.js 一樣不用金鑰）：
//   cd ~/carsales-copilot && git pull && cd functions && npm ci
//   node scripts/check-customer.js 陳怡君                 ← 用姓名找（預設找 demo-sales 名下的客戶）
//   node scripts/check-customer.js c6                     ← 用客戶 id 找
//   node scripts/check-customer.js 陳怡君 --sales <uid>    ← 找別的業務員名下的客戶

const PROJECT_ID = "carsales-copilot";
const args = process.argv.slice(2);
const salesIdx = args.indexOf("--sales");
const SALES_ID = salesIdx >= 0 ? args[salesIdx + 1] : "demo-sales";
const query = args.find((a, i) => !a.startsWith("--") && i !== salesIdx + 1);

if (!query) {
  console.error("用法：node scripts/check-customer.js <客戶姓名或 id> [--sales <業務員 uid>]");
  process.exit(1);
}

const admin = require("firebase-admin");
admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();

const show = (label, value) => console.log(`${label}：`, JSON.stringify(value ?? null, null, 2));

(async () => {
  let docs = [];
  const byId = await db.collection("customers").doc(query).get();
  if (byId.exists) docs = [byId];
  else {
    const snap = await db.collection("customers").where("salespersonId", "==", SALES_ID).get();
    docs = snap.docs.filter((d) => String(d.data().name || "").includes(query));
  }
  if (docs.length === 0) {
    console.log(`找不到客戶「${query}」（業務員 ${SALES_ID}）`);
    return;
  }

  for (const doc of docs) {
    const c = doc.data();
    console.log(`\n===== 客戶 ${doc.id}：${c.name}（業務員 ${c.salespersonId}）=====`);
    show("recommendedCars", c.recommendedCars);
    show("rivalCars", c.rivalCars);
    show("competitorComparison（舊欄位）", c.competitorComparison);

    if (!c.latestConversationId) {
      console.log("→ 沒有 latestConversationId：這位客戶還沒跑過 AI 分析");
      continue;
    }
    const conv = await db.collection("conversations").doc(c.latestConversationId).get();
    if (!conv.exists) {
      console.log(`→ latestConversationId ${c.latestConversationId} 找不到對話紀錄`);
      continue;
    }
    const a = conv.data().analysis || {};
    console.log(`\n最新對話 ${conv.id}（status: ${conv.data().status}）`);
    show("analysis.summary.interested_cars", a.summary && a.summary.interested_cars);
    show("analysis.recommended_cars", a.recommended_cars);
    show("analysis.rival_cars", a.rival_cars);

    const saved = Array.isArray(c.recommendedCars) ? c.recommendedCars.length : 0;
    const analyzed = Array.isArray(a.recommended_cars) ? a.recommended_cars.length : 0;
    console.log(
      analyzed === 0
        ? "\n判斷：AI 分析結果本身就沒有推薦車款 → 是 AI（或過濾掉了 AI 給的 car_id），不是存檔問題"
        : saved === 0
        ? "\n判斷：分析有推薦、但客戶資料沒有 → 存檔有問題"
        : "\n判斷：Firestore 有資料 → 如果畫面沒顯示，是前端讀取／顯示的問題"
    );
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
