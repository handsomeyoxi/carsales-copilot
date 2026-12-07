// 正式環境的展示資料（複賽 demo 用）：客戶內容由妤蓁設計
//
// ⚠️ 這支會寫進「正式」的 Firestore 和 Firebase Auth，不是 emulator
//
// 做的事：
//   1. 建立（或更新）展示帳號，uid 固定是 demo-sales
//   2. 寫入業務員、車款、6 位客戶、待辦、回訪提醒、2 筆已分析的對話（回訪軍師要用）
//   3. 清掉 demo-sales 名下「不在這份清單裡」的客戶、待辦、回訪、對話
//      → 彩排錄完音之後再跑一次，就能把陳怡君（劇本主角）恢復成還沒錄音的新客戶
//
// 用法（在 Google Cloud Shell 執行，它已經有權限，不用服務帳戶金鑰）：
//   cd ~/carsales-copilot && git pull
//   cd functions && npm ci
//   node scripts/seed-production.js --dry-run      ← 先看會寫什麼，不會真的寫
//   node scripts/seed-production.js --yes          ← 真的寫入；會問展示帳號的密碼
//
// 展示帳號的密碼不寫在程式裡（repo 是公開的），執行時輸入，或用環境變數 DEMO_PASSWORD

const PROJECT_ID = "carsales-copilot";
const SALES_ID = "demo-sales";
const DEMO_EMAIL = process.env.DEMO_EMAIL || "demo@carsales.tw";

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const CONFIRMED = args.includes("--yes");

for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"]) {
  if (process.env[name]) {
    console.error(`偵測到 ${name}=${process.env[name]}：這支是寫正式環境用的，本機 emulator 請用 seed-emulator.js`);
    process.exit(1);
  }
}

const DAY = 24 * 60 * 60 * 1000;
// 台灣時區的 YYYY-MM-DD，和後端 dueDate 格式一樣
const dateAfter = (n) => new Date(Date.now() + n * DAY).toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
// 快速做硬需求標籤：[類別, 內容, 信心]
const tags = (list) => list.map(([category, value, confidence = 85]) => ({ category, value, confidence, source: "ai" }));
const feelings = (list) => list.map(([category, label, confidence = 85]) => ({ category, label, confidence, source: "ai" }));

const salesperson = { name: "張偉明", brand: "BMW", email: DEMO_EMAIL, phone: "0912-345-678" };

const cars = [
  { id: "bmw-x5", brand: "BMW", name: "BMW X5", type: "SUV", priceFrom: 400, features: ["七人座選配", "駕駛輔助系統"], usage: "家庭" },
  { id: "bmw-x3", brand: "BMW", name: "BMW X3", type: "SUV", priceFrom: 260, features: ["好停車", "後座可放兒童座椅"], usage: "家庭、通勤" },
  { id: "bmw-x1", brand: "BMW", name: "BMW X1", type: "SUV", priceFrom: 200, features: ["省油", "好停車"], usage: "通勤" },
  { id: "bmw-i4", brand: "BMW", name: "BMW i4", type: "電動車", priceFrom: 280, features: ["純電", "加速感"], usage: "通勤" },
];

// 妤蓁設計的 6 位客戶（第 6 位陳怡君是劇本主角：現場錄音後由 AI 填需求，所以先留白）
const customers = [
  {
    id: "c1", name: "陳志豪", phone: "0900-000-001", source: "展間來訪", temperature: "hot",
    status: "following", lifecycleStage: "決策中", closeProbability: 78, lastContactDays: 2,
    interestedCar: "BMW X5", note: "太太下個月預產，想在月底前定車",
    hardNeeds: tags([["車款", "BMW X5", 95], ["車款", "Mercedes-Benz GLE", 80], ["預算", "約 400 萬", 92], ["車型", "SUV", 90], ["用途", "家庭用，要放嬰兒車", 88]]),
    emotionalValues: feelings([["家庭", "太太下個月預產", 95], ["時間", "想在月底前定車", 90]]),
  },
  {
    id: "c2", name: "林雅婷", phone: "0900-000-002", source: "電話詢問", temperature: "warm",
    status: "following", lifecycleStage: "需求確認", closeProbability: 52, lastContactDays: 5,
    interestedCar: "BMW X3", note: "喜歡喝紅酒，假日常載父母出門",
    hardNeeds: tags([["車款", "BMW X3", 90], ["車款", "Mercedes-Benz GLC", 80], ["預算", "約 270 萬", 85], ["車型", "SUV", 90], ["配備", "後座舒適", 82]]),
    emotionalValues: feelings([["家庭", "假日常載父母出門", 92], ["嗜好", "喜歡喝紅酒", 80]]),
  },
  {
    id: "c3", name: "王建國", phone: "0900-000-003", source: "展間來訪", temperature: "cold",
    status: "following", lifecycleStage: "需求確認", closeProbability: 25, lastContactDays: 14,
    interestedCar: "BMW X3", note: "家裡養兩隻貓，週末會帶貓去露營",
    hardNeeds: tags([["車款", "BMW X3", 80], ["車款", "Volvo XC60", 80], ["預算", "250 萬內", 85], ["車型", "SUV", 88], ["用途", "週末帶貓露營", 85]]),
    emotionalValues: feelings([["家庭", "養兩隻貓", 90], ["嗜好", "週末露營", 85]]),
  },
  {
    id: "c4", name: "黃子軒", phone: "0900-000-004", source: "官網預約", temperature: "warm",
    status: "new", lifecycleStage: "初次接觸", closeProbability: 35, lastContactDays: 1,
    interestedCar: "BMW i4", note: "工程師，對電動車和科技配備很有興趣",
    hardNeeds: tags([["車款", "BMW i4", 88], ["車款", "Tesla Model 3", 80], ["預算", "300 萬內", 85], ["車型", "電動車", 90], ["配備", "科技配備", 80]]),
    emotionalValues: feelings([["職業", "工程師，喜歡新科技", 85]]),
  },
  {
    id: "c5", name: "李承恩", phone: "0900-000-005", source: "舊客介紹", temperature: "hot",
    status: "won", lifecycleStage: "成交", closeProbability: 100, lastContactDays: 10,
    interestedCar: "BMW X3", note: "9/30 交車，下個月首次保養；女兒明年考大學",
    hardNeeds: tags([["車款", "BMW X3", 100], ["預算", "約 270 萬", 95], ["車型", "SUV", 95]]),
    emotionalValues: feelings([["家庭", "女兒明年考大學", 85]]),
  },
  {
    id: "c6", name: "陳怡君", phone: "0900-000-006", source: "展間來訪", temperature: "warm",
    status: "new", lifecycleStage: "初次接觸", closeProbability: 0, lastContactDays: 0,
    interestedCar: "", note: "",
    hardNeeds: [],
    emotionalValues: [],
  },
];

const todos = [
  { id: "td1", customerId: "c1", task: "確認白色 X5 現車與交車時間", priority: "high", due: 0, time: "10:00" },
  { id: "td2", customerId: "c1", task: "準備嬰兒座椅 ISOFIX 安裝示範", priority: "medium", due: 2, time: null },
  { id: "td3", customerId: "c2", task: "邀請父母一起試乘 X3", priority: "medium", due: 1, time: "14:00" },
  { id: "td4", customerId: "c3", task: "整理 X3 後車廂空間與寵物友善配件資料", priority: "low", due: 3, time: null },
  { id: "td5", customerId: "c4", task: "安排 i4 試乘並準備充電方案說明", priority: "high", due: 0, time: "16:00" },
  { id: "td6", customerId: "c5", task: "提醒李先生首次保養", priority: "medium", due: 7, time: null },
];

const followUps = [
  { id: "f1", customerId: "c1", due: 0, reason: "太太預產期將近，月底前是決策關鍵" },
  { id: "f2", customerId: "c2", due: 1, reason: "上次聯絡已 5 天，邀請父母一起試乘" },
  { id: "f3", customerId: "c3", due: 3, reason: "兩週沒聯絡，用露營話題重新接觸" },
  { id: "f4", customerId: "c4", due: 2, reason: "官網預約後盡快安排試乘" },
];

// 格式和 analyzeAfterConversation、analyzeInsight 存進 conversations 的一樣（回訪軍師要讀）
const conversations = [
  {
    id: "conv-demo-c1", customerId: "c1", daysAgo: 2,
    conversationText:
      "業務：上次您說對 BMW X5 比較有興趣，今天想看看實車嗎？\n客戶：對，我太太下個月就要生了，我想在月底前就把車定下來。預算大概 400 萬左右。\n客戶：我也有在看賓士 GLE，主要是要放嬰兒車，後車廂要夠大。",
    analysis: {
      summary: {
        customer_name: "陳志豪",
        key_points: ["主要考慮 BMW X5，賓士 GLE 為備選", "太太下個月預產，要放嬰兒車", "希望月底前完成訂車"],
        interested_cars: ["BMW X5", "Mercedes-Benz GLE"],
        concerns: ["仍在比較 GLE"],
      },
      lifecycle_stage: { stage: "決策中", stage_reason: "已鎖定車款與預算，有明確時間壓力", next_action: "提供 X5 現車與交車時程" },
      close_probability: {
        percentage: 78, level: "高",
        positive_signals: ["明確預算", "有時間壓力（預產期）"],
        risk_signals: ["仍在比較賓士 GLE"],
        suggestion: "強調 X5 交車時程與後車廂空間",
      },
    },
    insight: {
      hard_needs: [
        { category: "車款", value: "BMW X5", confidence: 95, evidence: "上次您說對 BMW X5 比較有興趣" },
        { category: "預算", value: "約 400 萬", confidence: 92, evidence: "預算大概 400 萬左右" },
      ],
      emotional_values: [
        { category: "家庭", label: "太太下個月預產", confidence: 95, evidence: "我太太下個月就要生了" },
        { category: "時間", label: "想在月底前定車", confidence: 90, evidence: "我想在月底前就把車定下來" },
      ],
      concerns: ["仍在比較 GLE"],
      emotion: { interest_level: 4, mood: "有興趣，時間有點趕", evidence: ["我想在月底前就把車定下來"], empathy_script: "恭喜你們！交車時間我幫你抓好。" },
    },
  },
  {
    id: "conv-demo-c2", customerId: "c2", daysAgo: 5,
    conversationText:
      "業務：林小姐，X3 開起來感覺如何？\n客戶：還不錯，後座比我想像的大。我假日常載爸媽出門，這點很重要。\n客戶：不過我也在看賓士 GLC，預算大概 270 萬。",
    analysis: {
      summary: {
        customer_name: "林雅婷",
        key_points: ["X3 試乘反應不錯，也在比較賓士 GLC", "假日常載父母，在意後座舒適", "預算約 270 萬"],
        interested_cars: ["BMW X3", "Mercedes-Benz GLC"],
        concerns: ["仍在比較 GLC"],
      },
      lifecycle_stage: { stage: "需求確認", stage_reason: "試乘完成，仍在比較品牌", next_action: "邀請父母一起試乘" },
      close_probability: {
        percentage: 52, level: "中",
        positive_signals: ["試乘反應佳", "預算明確"],
        risk_signals: ["仍在比較 GLC"],
        suggestion: "邀請父母一起試乘，讓長輩體驗後座",
      },
    },
    insight: {
      hard_needs: [{ category: "車款", value: "BMW X3", confidence: 90, evidence: "X3 開起來感覺如何？還不錯" }],
      emotional_values: [{ category: "家庭", label: "假日常載父母出門", confidence: 92, evidence: "我假日常載爸媽出門，這點很重要" }],
      concerns: ["仍在比較 GLC"],
      emotion: { interest_level: 3, mood: "有興趣但還在比較", evidence: ["不過我也在看賓士 GLC"], empathy_script: "多比較是對的，我幫你整理兩台的差異。" },
    },
  },
];

function summary() {
  console.log(`專案：${PROJECT_ID}（正式環境）`);
  console.log(`展示帳號：${DEMO_EMAIL}（uid：${SALES_ID}）`);
  console.log(`業務員 1 位、車款 ${cars.length} 台、客戶 ${customers.length} 位、待辦 ${todos.length} 筆、回訪 ${followUps.length} 筆、已分析對話 ${conversations.length} 筆`);
  console.log(`客戶：${customers.map((c) => c.name).join("、")}`);
  console.log("demo-sales 名下不在這份清單裡的客戶、待辦、回訪、對話會被刪除（例如彩排時的錄音）");
}

async function askPassword() {
  if (process.env.DEMO_PASSWORD) return process.env.DEMO_PASSWORD;
  const readline = require("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pw = (await rl.question("請輸入展示帳號的密碼（至少 8 個字）：")).trim();
  rl.close();
  return pw;
}

async function main() {
  summary();
  if (DRY_RUN) {
    console.log("\n--dry-run：只顯示內容，沒有寫入任何東西");
    return;
  }
  if (!CONFIRMED) {
    console.log("\n確認沒問題後，加上 --yes 再執行一次才會真的寫入");
    return;
  }

  const password = await askPassword();
  if (password.length < 8) throw new Error("密碼至少要 8 個字");

  // Cloud Shell 用登入者的權限呼叫 API，要指定由哪個專案計費／計額度
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = process.env.GOOGLE_CLOUD_QUOTA_PROJECT || PROJECT_ID;
  const admin = require("firebase-admin");
  const { Timestamp } = require("firebase-admin/firestore");
  const { hardNeedsToNeeds } = require("../src/tags");
  admin.initializeApp({ projectId: PROJECT_ID });
  const db = admin.firestore();
  const ts = (n) => Timestamp.fromDate(new Date(Date.now() + n * DAY));

  // 1. 展示帳號
  try {
    await admin.auth().updateUser(SALES_ID, { email: DEMO_EMAIL, password, displayName: salesperson.name });
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
    await admin.auth().createUser({ uid: SALES_ID, email: DEMO_EMAIL, password, displayName: salesperson.name });
  }
  console.log("✓ 展示帳號");

  // 2. 清掉 demo-sales 名下不在清單裡的資料
  const keep = {
    customers: new Set(customers.map((c) => c.id)),
    todos: new Set(todos.map((t) => t.id)),
    followUps: new Set(followUps.map((f) => f.id)),
    conversations: new Set(conversations.map((c) => c.id)),
    // 錄音同意紀錄不放示範資料：彩排時留下的全部清掉，不然隱私頁會出現已刪除客戶的紀錄
    consents: new Set(),
  };
  let removed = 0;
  for (const [col, ids] of Object.entries(keep)) {
    const snap = await db.collection(col).where("salespersonId", "==", SALES_ID).get();
    const extra = snap.docs.filter((d) => !ids.has(d.id));
    for (let i = 0; i < extra.length; i += 400) {
      const batch = db.batch();
      extra.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    removed += extra.length;
  }
  console.log(`✓ 清掉舊資料 ${removed} 筆`);

  // 3. 寫入展示資料（同一個 id 直接覆蓋，不保留舊欄位）
  const batch = db.batch();
  const now = Timestamp.now();
  batch.set(db.collection("salespersons").doc(SALES_ID), { ...salesperson, updatedAt: now });
  for (const { id, ...car } of cars) batch.set(db.collection("cars").doc(id), car);
  for (const { id, lastContactDays, ...c } of customers) {
    batch.set(db.collection("customers").doc(id), {
      ...c,
      salespersonId: SALES_ID,
      statusSource: "ai",
      needs: hardNeedsToNeeds(c.hardNeeds),
      concerns: [],
      lastContactAt: ts(-lastContactDays),
      createdAt: ts(-(lastContactDays + 7)),
    });
  }
  for (const { id, due, ...t } of todos) {
    batch.set(db.collection("todos").doc(id), { ...t, salespersonId: SALES_ID, dueDate: dateAfter(due), isDone: false, source: "ai", createdAt: now });
  }
  for (const { id, due, reason, customerId } of followUps) {
    batch.set(db.collection("followUps").doc(id), {
      customerId, salespersonId: SALES_ID, followUpDate: ts(due), dueDate: dateAfter(due),
      reason, followUpScript: null, isDone: false, createdAt: now,
    });
  }
  for (const { id, daysAgo, ...c } of conversations) {
    batch.set(db.collection("conversations").doc(id), {
      ...c, salespersonId: SALES_ID, source: "text", status: "analyzed", createdAt: ts(-daysAgo), analyzedAt: ts(-daysAgo),
    });
  }
  await batch.commit();
  console.log("✓ 展示資料");
  console.log(`\n✅ 完成！用 ${DEMO_EMAIL} 和剛剛輸入的密碼登入`);
}

main().catch((error) => {
  console.error("\n❌ 失敗：", error.message);
  if (/quota project|PERMISSION_DENIED|insufficient|credential/i.test(error.message)) {
    console.error("   權限問題：請確認是在 Cloud Shell 用專案擁有者的帳號執行");
  }
  process.exit(1);
});
