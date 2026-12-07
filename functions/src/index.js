const functions = require("firebase-functions");
const admin = require("firebase-admin");
// FieldValue、Timestamp 直接從這裡載入：在本機測試環境中 admin.firestore.FieldValue 會是 undefined
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { analyzeConversation, analyzeAfterConversation, generateQuotation } = require("./gemini");
const { analyzeInsight, followUpAdvisor } = require("./advisor");
const { mergeTags, mergeStrings, hardNeedsToNeeds, needsToHardNeeds } = require("./tags");
const { SINGLE_VALUE_CATEGORIES, TAG_TEXT_FIELDS, CATEGORIES_BY_GROUP } = require("./tagCategories");
const { askGemini } = require("./ai");
const { ensureBrandCatalog } = require("./catalog");
const { statusFromStage, isReturningCustomer } = require("./stage");

admin.initializeApp();
const db = admin.firestore();

function setCORS(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
}


// ===== 登入驗證 =====
// 前端每個請求都帶 Authorization: Bearer <Firebase ID token>，這裡確認是誰、只能動自己的資料：
// - salespersonId 一律換成登入帳號的 uid（前端傳什麼都不算數）
// - 有 customerId、conversationId、待辦 id 的請求，確認那筆資料屬於這位業務員
// 本機測試想跳過登入：functions/.env 設 SKIP_AUTH=true（只在 emulator 有效，部署後自動失效）
const SKIP_AUTH = process.env.SKIP_AUTH === "true" && process.env.FUNCTIONS_EMULATOR === "true";
if (SKIP_AUTH) console.warn("⚠️ SKIP_AUTH=true：已跳過登入驗證，只能在本機測試使用！");

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function verifyUser(req) {
  const header = req.get("Authorization") || "";
  const match = header.match(/^Bearer (.+)$/);
  if (!match) throw new AuthError(401, "請先登入");
  try {
    const decoded = await admin.auth().verifyIdToken(match[1]);
    return decoded.uid;
  } catch {
    throw new AuthError(401, "登入已過期，請重新登入");
  }
}

// 資料的 salespersonId 不是自己 → 403；舊資料沒有 salespersonId 就放行
function checkOwner(data, uid, what) {
  if (data && data.salespersonId && data.salespersonId !== uid) {
    throw new AuthError(403, `沒有權限存取這筆${what}`);
  }
}

async function checkAccess(req, uid) {
  const body = req.body && typeof req.body === "object" ? req.body : {};

  const conversationId = body.conversationId || body.sessionId;
  if (conversationId) {
    const snap = await db.collection("conversations").doc(conversationId).get();
    if (snap.exists) {
      checkOwner(snap.data(), uid, "對話紀錄");
      // 對話沒記業務員的話，用它的客戶判斷
      if (!snap.data().salespersonId && snap.data().customerId) {
        const customer = await db.collection("customers").doc(snap.data().customerId).get();
        if (customer.exists) checkOwner(customer.data(), uid, "客戶");
      }
    }
  }

  if (body.customerId) {
    const snap = await db.collection("customers").doc(body.customerId).get();
    if (snap.exists) checkOwner(snap.data(), uid, "客戶");
  }
}

// 每個 API 一開始呼叫：通過回傳 true；沒登入或沒權限時已經回錯誤，回傳 false
async function authorize(req, res, { todoId } = {}) {
  if (SKIP_AUTH) return true;
  try {
    const uid = await verifyUser(req);
    await checkAccess(req, uid);
    if (todoId) {
      const snap = await db.collection("todos").doc(todoId).get();
      if (snap.exists) checkOwner(snap.data(), uid, "待辦");
    }
    // 前端傳的 salespersonId 不算數，一律用登入帳號
    if (req.body && typeof req.body === "object") req.body.salespersonId = uid;
    if (req.query) req.query.salespersonId = uid;
    return true;
  } catch (error) {
    if (error instanceof AuthError) {
      res.status(error.status).json({ error: error.message, code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" });
      return false;
    }
    console.error("authorize error:", error);
    res.status(500).json({ error: "登入驗證失敗" });
    return false;
  }
}

// 錯誤回應：Gemini 金鑰失效時回 503 並講清楚，其他錯誤用原本的訊息
function sendError(res, error, fallbackMessage) {
  if (error && error.code === "API_KEY_INVALID") {
    return res.status(503).json({ error: error.message, code: "API_KEY_INVALID" });
  }
  return res.status(500).json({ error: fallbackMessage });
}

// ===== 對話紀錄 conversations/{conversationId} =====
// stt-server（錄音）和這裡（AI 分析）共用同一筆文件，欄位說明見 docs/conversations.md
// - 錄音：stt-server 建立 → 分段轉文字 → 整理後寫入 conversationText，status = "transcribed"
// - 分析：analyzeAfterConversation 帶 conversationId 就更新同一筆，status = "analyzed"
//         沒帶 conversationId（例如直接貼文字）才新增一筆，source = "text"
// 舊的前端會傳 sessionId，當成 conversationId 處理
async function loadConversation(conversationId) {
  if (!conversationId) return { ref: null, data: null };
  const ref = db.collection("conversations").doc(conversationId);
  const snap = await ref.get();
  return snap.exists ? { ref, data: snap.data() } : { ref: null, data: null, missing: true };
}


// ===== 共用工具：業務員品牌、車款、日期、客戶狀態 =====

const STATUSES = ["new", "following", "won"];
const PRIORITIES = ["high", "medium", "low"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// 讀業務員資料（salespersons/{uid}），沒有就回傳 null
async function getSalesperson(salespersonId) {
  if (!salespersonId) return null;
  const doc = await db.collection("salespersons").doc(salespersonId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}

// 取得可推薦的車款：有品牌就只拿自家品牌的車；沒有設定品牌（舊資料）才拿全部
// 品牌還沒有任何車款時，由 catalog.js 請 Gemini 產生台灣車款清單、用維基百科補照片（每個品牌只做一次）
const catalogDeps = { db, FieldValue, askGemini };
async function getCarsForBrand(brand) {
  if (brand) return ensureBrandCatalog(brand, catalogDeps);
  const snap = await db.collection("cars").get();
  return snap.docs.map((doc) => ({ car_id: doc.id, ...doc.data() }));
}

// 給前端（首頁幻燈片等）用的車款格式：不含內部欄位
function carForClient({ car_id, brand, name, type, priceFrom, features, usage, image, source }) {
  return {
    id: car_id,
    brand,
    name,
    type: type || null,
    priceFrom: priceFrom ?? null,
    features: features || [],
    usage: usage || "",
    image: image || null, // { url, thumbUrl, pageUrl, fileUrl, artist, license, credit }：顯示時要標註來源
    aiGenerated: source === "ai", // AI 產生的價格與規格僅供參考
  };
}

// 前端「新客戶先錄音」時用的暫時名字（或 AI 回傳「客戶」「未提及」這種不是名字的內容）
function isPlaceholderName(name) {
  const n = String(name || "").trim();
  return !n || /^新客戶/.test(n) || /^(客戶|顧客|未知|不明|未提及|無)$/.test(n);
}

// "2026-10-31" 加 n 天 → "2026-11-03"（純日期運算，不受時區影響）
function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// 車款定價（元）：優先用 price（元），沒有就用 priceFrom（萬元）換算
function basePriceOf(car) {
  if (Number.isFinite(Number(car.price)) && Number(car.price) > 0) return Math.round(Number(car.price));
  if (Number.isFinite(Number(car.priceFrom)) && Number(car.priceFrom) > 0) return Math.round(Number(car.priceFrom) * 10000);
  return null;
}

// 報價單的所有數字都在這裡算，AI 不碰
// optionItems：客戶選的選配名稱（要存在於 cars.options）；discount：業務員給的折扣（元），沒給就用車款預設折扣
function computeQuotation(car, { optionItems = [], discount } = {}) {
  const basePrice = basePriceOf(car);
  if (basePrice === null) return null;

  const carOptions = Array.isArray(car.options) ? car.options : [];
  const options = carOptions
    .map((o) => ({ item: o.item || o.name, price: Math.round(Number(o.price) || 0) }))
    .filter((o) => o.item && optionItems.includes(o.item));

  const subtotal = basePrice + options.reduce((sum, o) => sum + o.price, 0);
  const rawDiscount = Number(discount ?? car.discount ?? 0);
  const safeDiscount = Number.isFinite(rawDiscount) ? Math.min(Math.max(Math.round(rawDiscount), 0), subtotal) : 0;

  return {
    base_price: basePrice,
    options,
    subtotal,
    discount: safeDiscount,
    final_price: subtotal - safeDiscount,
    currency: "TWD",
  };
}


exports.analyzeConversation = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { conversationText, salespersonId } = req.body;

    if (!conversationText) {
      return res.status(400).json({ error: "conversationText 是必填欄位" });
    }

    // 只拿業務員自家品牌的車給 AI 推薦
    const salesperson = await getSalesperson(salespersonId);
    const brand = salesperson ? salesperson.brand || null : null;
    const carInventory = await getCarsForBrand(brand);

    const result = await analyzeConversation(conversationText, carInventory, brand);

    return res.status(200).json({ success: true, brand, data: result });
  } catch (error) {
    console.error("analyzeConversation error:", error);
    return sendError(res, error, "AI 分析失敗，請稍後再試");
  }
});


  exports.analyzeAfterConversation = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const body = req.body || {};
    const conversationId = body.conversationId || body.sessionId || null;
    const conversation = await loadConversation(conversationId);
    if (conversation.missing) {
      return res.status(404).json({ error: "找不到這筆對話紀錄（conversationId）" });
    }
    const stored = conversation.data || {};

    // 有 conversationId 時，逐字稿、客戶、業務員都可以從錄音那筆資料拿
    const conversationText = body.conversationText || stored.conversationText;
    const customerId = body.customerId || stored.customerId;
    const salespersonId = body.salespersonId || stored.salespersonId || null;

    if (!conversationText || !customerId) {
      return res.status(400).json({
        error: "需要 conversationText 和 customerId（或傳已轉好文字、已綁定客戶的 conversationId）",
      });
    }
    if (stored.customerId && body.customerId && stored.customerId !== body.customerId) {
      return res.status(400).json({ error: "customerId 和這筆對話紀錄綁定的客戶不一致" });
    }

    const customerRef = db.collection("customers").doc(customerId);
    const [customerDoc, salesperson] = await Promise.all([customerRef.get(), getSalesperson(salespersonId)]);
    const customerHistory = customerDoc.exists ? customerDoc.data() : null;
    const brand = salesperson ? salesperson.brand || null : null;
    const carInventory = await getCarsForBrand(brand);

    // 這位客戶之前是否來過：數「這次以外」已分析過的對話（重新分析同一段對話不算來過）
    const currentConversationId = conversation.ref ? conversation.ref.id : null;
    const pastConversations = await db.collection("conversations").where("customerId", "==", customerId).get();
    const otherAnalyzedCount = pastConversations.docs.filter(
      (d) => d.id !== currentConversationId && d.data().status === "analyzed"
    ).length;
    const returning = isReturningCustomer(customerHistory, otherAnalyzedCount);

    const today = toTaipeiDate(new Date());
    // 回傳的結果已補齊預設值，少欄位也不會讓後面的程式掛掉
    const result = await analyzeAfterConversation(conversationText, customerHistory, { today, brand, carInventory });

    const timestamp = FieldValue.serverTimestamp();

    const record = {
      customerId,
      salespersonId,
      conversationText,
      analysis: result,
      status: "analyzed",
      analyzedAt: timestamp,
    };
    let conversationRef = conversation.ref;
    if (conversationRef) {
      await conversationRef.set(record, { merge: true });
    } else {
      conversationRef = await db.collection("conversations").add({ ...record, source: "text", createdAt: timestamp });
    }

    // 更新客戶：AI 判斷不出來的欄位不覆蓋舊值
    const customerUpdate = {
      lastContactAt: timestamp,
      latestConversationId: conversationRef.id,
      closeAnalysis: result.close_probability,
      competitorComparison: result.competitor_comparison,
      // 芷璇新增：推薦自家車款（每台附跟對手的比較）、對手車款
      recommendedCars: result.recommended_cars,
      rivalCars: result.rival_cars,
      // AI 摘要頁用：最近一次對話的重點、生命週期判斷理由（不用另外再查 conversations）
      latestAnalysis: {
        conversationId: conversationRef.id,
        analyzedAt: new Date().toISOString(),
        durationSec: Number(stored.durationSec) || null,
        summary: result.summary,
        lifecycle: result.lifecycle_stage,
      },
    };
    if (salespersonId && !(customerHistory && customerHistory.salespersonId)) {
      customerUpdate.salespersonId = salespersonId;
    }
    if (result.lifecycle_stage.stage) customerUpdate.lifecycleStage = result.lifecycle_stage.stage;

    // 新客戶先錄音再建檔：前端先用「新客戶 12/04 14:30」這種暫時的名字建檔，AI 從對話聽到姓名就換掉
    const heardName = result.summary && result.summary.customer_name;
    const currentName = customerHistory && customerHistory.name;
    if (heardName && isPlaceholderName(currentName) && !isPlaceholderName(heardName)) {
      customerUpdate.name = heardName.trim().slice(0, 30);
    }
    if (result.close_probability.percentage !== null) {
      customerUpdate.closeProbability = result.close_probability.percentage;
    }

    // 客戶狀態：業務員手動改過（statusSource = manual）就不讓 AI 蓋掉
    const derivedStatus = statusFromStage(result.lifecycle_stage.stage, { returning });
    const manuallySet = customerHistory && customerHistory.statusSource === "manual";
    if (derivedStatus && !manuallySet) {
      customerUpdate.status = derivedStatus;
      customerUpdate.statusSource = "ai";
    } else if (!customerHistory || !customerHistory.status) {
      // 新客戶又判斷不出階段時，至少給一個預設狀態，前端才分得了類
      customerUpdate.status = "new";
      customerUpdate.statusSource = "ai";
    }

    await customerRef.set(customerUpdate, { merge: true });

    // 待辦：存真正的日期 dueDate，前端月曆才放得上去
    const todoBatch = db.batch();
    for (const todo of result.todos) {
      const todoRef = db.collection("todos").doc();
      todoBatch.set(todoRef, {
        customerId,
        salespersonId: salespersonId || null,
        conversationId: conversationRef.id,
        task: todo.task,
        priority: todo.priority,
        dueDate: addDays(today, todo.due_in_days),
        dueDateSuggestion: todo.due_date_suggestion,
        time: null,
        isDone: false,
        source: "ai",
        createdAt: timestamp,
      });
    }
    await todoBatch.commit();

    const followUpDate = new Date();
    followUpDate.setDate(followUpDate.getDate() + result.follow_up.suggested_date);

    await db.collection("followUps").add({
      customerId,
      salespersonId: salespersonId || null,
      followUpDate: Timestamp.fromDate(followUpDate),
      dueDate: addDays(today, result.follow_up.suggested_date),
      followUpScript: result.follow_up.follow_up_script,
      reason: result.follow_up.suggested_date_reason,
      isDone: false,
      createdAt: timestamp,
    });

    return res.status(200).json({
      success: true,
      conversationId: conversationRef.id,
      status: customerUpdate.status || (customerHistory && customerHistory.status) || null,
      data: result,
    });
  } catch (error) {
    console.error("analyzeAfterConversation error:", error);
    return sendError(res, error, "AI 分析失敗，請稍後再試");
  }
});


exports.generateQuotation = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { customerId, carId, conversationText, optionItems, discount } = req.body;

    if (!customerId || !carId) {
      return res.status(400).json({ error: "customerId 和 carId 是必填欄位" });
    }

    const [customerDoc, carDoc] = await Promise.all([
      db.collection("customers").doc(customerId).get(),
      db.collection("cars").doc(carId).get(),
    ]);

    if (!customerDoc.exists) return res.status(404).json({ error: "找不到客戶資料" });
    if (!carDoc.exists) return res.status(404).json({ error: "找不到車款資料" });

    const car = { car_id: carId, ...carDoc.data() };
    const pricing = computeQuotation(car, {
      optionItems: Array.isArray(optionItems) ? optionItems : [],
      discount,
    });
    if (!pricing) {
      return res.status(400).json({ error: "這台車沒有價格資料（price 或 priceFrom），無法報價" });
    }

    const customer = customerDoc.data();
    const text = await generateQuotation(customer, car, pricing, conversationText || "");

    const today = toTaipeiDate(new Date());
    const quotation = {
      date: today,
      valid_until: addDays(today, 7),
      customer_name: customer.name || null,
      car_model: car.name || null,
      ...pricing,
      notes: text.notes,
      salesperson_message: text.salesperson_message,
    };

    const quotationRef = await db.collection("quotations").add({
      customerId,
      carId,
      quotation,
      createdAt: FieldValue.serverTimestamp(),
    });

    return res.status(200).json({
      success: true,
      quotationId: quotationRef.id,
      data: { quotation },
    });
  } catch (error) {
    console.error("generateQuotation error:", error);
    return sendError(res, error, "報價單生成失敗，請稍後再試");
  }
});


exports.getDashboard = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { salespersonId } = req.query;

    if (!salespersonId) {
      return res.status(400).json({ error: "salespersonId 是必填參數" });
    }

    const sevenDaysLater = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // todos、followUps 用了 where＋orderBy，需要 firestore.indexes.json 裡的複合索引
    const [customersSnap, todosSnap, followUpsSnap, consentsSnap] = await Promise.all([
      db.collection("customers").where("salespersonId", "==", salespersonId).get(),
      db.collection("todos")
        .where("salespersonId", "==", salespersonId)
        .where("isDone", "==", false)
        .orderBy("createdAt", "desc")
        .get(),
      db.collection("followUps")
        .where("salespersonId", "==", salespersonId)
        .where("isDone", "==", false)
        .where("followUpDate", "<=", sevenDaysLater)
        .orderBy("followUpDate", "asc")
        .get(),
      // 錄音同意紀錄：只用一個 where，不用另外建複合索引，排序在下面程式裡做
      db.collection("consents").where("salespersonId", "==", salespersonId).get(),
    ]);

    // 客戶在程式裡排序：用 orderBy 的話，還沒有 closeProbability 的新客戶會整個查不到
    const customers = customersSnap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => (b.closeProbability ?? -1) - (a.closeProbability ?? -1));
    const todos = todosSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const followUps = followUpsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    // 新的在前面；含已撤回的（隱私頁要顯示完整紀錄），前端判斷能不能錄音只看 status === "active"
    const consents = consentsSnap.docs
      .map((doc) => consentForClient(doc.id, doc.data()))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    // 芷璇加：登入後前端要知道業務員的姓名、品牌（沒填過資料就是 null，前端會帶去填資料頁）
    const salesperson = await getSalesperson(salespersonId);
    // 自家品牌車款（首頁幻燈片用）；品牌第一次使用時會產生車款目錄，可能要多等十幾秒
    const cars = salesperson && salesperson.brand ? (await getCarsForBrand(salesperson.brand)).map(carForClient) : [];

    return res.status(200).json({
      success: true,
      data: {
        salesperson,
        cars,
        stats: {
          totalCustomers: customers.length,
          highProbability: customers.filter((c) => c.closeProbability >= 70).length,
          pendingTodos: todos.length,
          upcomingFollowUps: followUps.length,
          byStatus: {
            new: customers.filter((c) => c.status === "new").length,
            following: customers.filter((c) => c.status === "following").length,
            won: customers.filter((c) => c.status === "won").length,
          },
        },
        customers,
        todos,
        followUps,
        consents,
      },
    });
  } catch (error) {
    console.error("getDashboard error:", error);
    return res.status(500).json({ error: "Dashboard 資料載入失敗" });
  }
});


// ===== 錄音同意紀錄 consents/{consentId} =====
// 海報、簡介寫的「錄音前取得同意並留存紀錄、可隨時撤回」：同意紀錄存在 Firestore，重新整理或重新登入都還在
// 欄位：{ customerId, salespersonId, method, status: "active" | "revoked", createdAt, revokedAt }
// 撤回只改 status、記 revokedAt，不刪紀錄（才留得下「什麼時候同意、什麼時候撤回」）
const CONSENT_METHOD_MAX = 50;

// 客戶一定要存在、而且是這位業務員的（authorize 對不存在的客戶會放行，這裡要再擋一次）
async function checkCustomerOwned(customerId, salespersonId) {
  const snap = await db.collection("customers").doc(customerId).get();
  if (!snap.exists) throw new AuthError(404, "找不到這位客戶，請先建立客戶資料再記錄同意");
  if (!SKIP_AUTH && snap.data().salespersonId !== salespersonId) {
    throw new AuthError(403, "沒有權限存取這位客戶");
  }
  return snap.data();
}

function consentForClient(id, data) {
  const toIso = (t) => (t && typeof t.toDate === "function" ? t.toDate().toISOString() : t || null);
  return {
    id,
    customerId: data.customerId,
    salespersonId: data.salespersonId || null,
    method: data.method || null,
    status: data.status === "revoked" ? "revoked" : "active",
    createdAt: toIso(data.createdAt),
    revokedAt: toIso(data.revokedAt),
  };
}

function sendAuthError(res, error) {
  if (error instanceof AuthError) {
    res.status(error.status).json({ error: error.message, code: error.status === 403 ? "FORBIDDEN" : "NOT_FOUND" });
    return true;
  }
  return false;
}

// 新增同意紀錄：body { customerId, method, consentId? }
// consentId 可以由前端自己產生（跟 saveCustomer 一樣），畫面就不用等後端回傳 id；同一個 id 重送不會重複新增
exports.saveConsent = functions.runWith({ timeoutSeconds: 60 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { customerId, salespersonId, method, consentId } = req.body || {};
    if (!customerId) return res.status(400).json({ error: "customerId 是必填欄位" });
    if (typeof method !== "string" || method.trim() === "") {
      return res.status(400).json({ error: "method（同意方式）是必填欄位" });
    }
    if (consentId !== undefined && (typeof consentId !== "string" || !/^[\w-]{1,100}$/.test(consentId))) {
      return res.status(400).json({ error: "consentId 格式不正確" });
    }

    await checkCustomerOwned(customerId, salespersonId);

    const ref = consentId ? db.collection("consents").doc(consentId) : db.collection("consents").doc();
    const existing = await ref.get();
    if (existing.exists) {
      // 同一個 id 重送（例如網路重試）：是自己的就直接回傳原本那筆，不是自己的就拒絕
      if (existing.data().salespersonId !== salespersonId && !SKIP_AUTH) {
        return res.status(403).json({ error: "沒有權限存取這筆同意紀錄", code: "FORBIDDEN" });
      }
      return res.status(200).json({ success: true, data: consentForClient(ref.id, existing.data()) });
    }

    const record = {
      customerId,
      salespersonId: salespersonId || null,
      method: method.trim().slice(0, CONSENT_METHOD_MAX),
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      revokedAt: null,
    };
    await ref.set(record);
    const saved = await ref.get();
    return res.status(200).json({ success: true, data: consentForClient(ref.id, saved.data()) });
  } catch (error) {
    if (sendAuthError(res, error)) return;
    console.error("saveConsent error:", error);
    return res.status(500).json({ error: "錄音同意紀錄儲存失敗" });
  }
});

// 撤回同意：body { consentId }；已經撤回的再撤一次不會改掉原本的 revokedAt
exports.revokeConsent = functions.runWith({ timeoutSeconds: 60 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { consentId, salespersonId } = req.body || {};
    if (!consentId || typeof consentId !== "string") {
      return res.status(400).json({ error: "consentId 是必填欄位" });
    }

    const ref = db.collection("consents").doc(consentId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "找不到這筆同意紀錄" });
    const data = snap.data();
    if (!SKIP_AUTH && data.salespersonId !== salespersonId) {
      return res.status(403).json({ error: "沒有權限存取這筆同意紀錄", code: "FORBIDDEN" });
    }
    // 客戶也要是自己的（避免客戶被轉給別的業務員後，原業務員還能動）
    await checkCustomerOwned(data.customerId, salespersonId);

    if (data.status !== "revoked") {
      await ref.update({ status: "revoked", revokedAt: FieldValue.serverTimestamp() });
    }
    const saved = await ref.get();
    return res.status(200).json({ success: true, data: consentForClient(ref.id, saved.data()) });
  } catch (error) {
    if (sendAuthError(res, error)) return;
    console.error("revokeConsent error:", error);
    return res.status(500).json({ error: "撤回同意失敗" });
  }
});


// 業務員註冊／修改資料：存 salespersons/{uid}，brand 決定推薦哪個品牌的車
exports.saveSalesperson = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { salespersonId, name, phone, email, brand } = req.body;

    if (!salespersonId) return res.status(400).json({ error: "salespersonId 是必填欄位" });

    const update = { updatedAt: FieldValue.serverTimestamp() };
    if (name !== undefined) update.name = name;
    if (phone !== undefined) update.phone = phone;
    if (email !== undefined) update.email = email;
    if (brand !== undefined) {
      if (typeof brand !== "string" || brand.trim() === "") {
        return res.status(400).json({ error: "brand 不能是空的" });
      }
      update.brand = brand.trim();
    }

    const ref = db.collection("salespersons").doc(salespersonId);
    await ref.set(update, { merge: true });
    // 選好品牌就先準備這個品牌的車款目錄，進首頁時就不用等（catalog.js 失敗也不會丟錯，不影響存檔）
    if (update.brand) await getCarsForBrand(update.brand);
    const saved = await ref.get();

    return res.status(200).json({ success: true, data: { id: saved.id, ...saved.data() } });
  } catch (error) {
    console.error("saveSalesperson error:", error);
    return res.status(500).json({ error: "業務員資料儲存失敗" });
  }
});


// 業務員手動改客戶狀態：標記 statusSource = manual，之後 AI 分析就不會蓋掉
// 傳 status: null 代表「交還給 AI 判斷」
exports.updateCustomerStatus = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { customerId, status } = req.body;

    if (!customerId) return res.status(400).json({ error: "customerId 是必填欄位" });
    if (status !== null && !STATUSES.includes(status)) {
      return res.status(400).json({ error: "status 只能是 new / following / won，或 null（交還給 AI）" });
    }

    const update =
      status === null
        ? { statusSource: "ai" }
        : { status, statusSource: "manual", statusUpdatedAt: FieldValue.serverTimestamp() };

    await db.collection("customers").doc(customerId).set(update, { merge: true });
    return res.status(200).json({ success: true, data: { customerId, ...update, statusUpdatedAt: undefined } });
  } catch (error) {
    console.error("updateCustomerStatus error:", error);
    return res.status(500).json({ error: "客戶狀態更新失敗" });
  }
});

// 業務員新增或修改客戶基本資料、客戶需求
// - customerId 不存在（或沒帶）= 新增：需要 salespersonId、name。前端可以自己產生 customerId，畫面就不用等後端回傳 id
// - customerId 已存在 = 修改：只改有傳的欄位
// - needs（客戶需求表單）會轉成手動硬需求標籤存進 hardNeeds，之後 AI 分析不會蓋掉；needs 由 hardNeeds 重新算
// - 客戶狀態（status）不在這裡改，請用 updateCustomerStatus
const TEMPERATURES = ["hot", "warm", "cold"];
const CUSTOMER_TEXT_FIELDS = ["phone", "source", "note", "interestedCar"];

exports.saveCustomer = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const body = req.body || {};
    const { customerId, salespersonId, name, temperature, needs } = body;

    if (name !== undefined && (typeof name !== "string" || name.trim() === "")) {
      return res.status(400).json({ error: "name 不能是空的" });
    }
    if (temperature !== undefined && temperature !== null && !TEMPERATURES.includes(temperature)) {
      return res.status(400).json({ error: "temperature 只能是 hot / warm / cold" });
    }
    if (needs !== undefined && (needs === null || typeof needs !== "object" || Array.isArray(needs))) {
      return res.status(400).json({ error: "needs 格式不對" });
    }

    const ref = customerId ? db.collection("customers").doc(customerId) : db.collection("customers").doc();
    const snap = customerId ? await ref.get() : null;
    const isNew = !snap || !snap.exists;
    const current = isNew ? {} : snap.data();

    if (isNew && (!salespersonId || name === undefined)) {
      return res.status(400).json({ error: "新增客戶需要 salespersonId 和 name" });
    }

    const update = { updatedAt: FieldValue.serverTimestamp() };
    if (name !== undefined) update.name = name.trim();
    if (temperature !== undefined) update.temperature = temperature;
    for (const field of CUSTOMER_TEXT_FIELDS) {
      if (body[field] !== undefined) {
        update[field] = typeof body[field] === "string" && body[field].trim() !== "" ? body[field].trim() : null;
      }
    }
    if (needs !== undefined) {
      update.hardNeeds = needsToHardNeeds(needs, current.hardNeeds);
      update.needs = hardNeedsToNeeds(update.hardNeeds);
    }

    if (isNew) {
      Object.assign(update, {
        salespersonId,
        status: "new",
        statusSource: "ai",
        lifecycleStage: null,
        closeProbability: null,
        hardNeeds: update.hardNeeds || [],
        needs: update.needs || hardNeedsToNeeds([]),
        emotionalValues: [],
        concerns: [],
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    await ref.set(update, { merge: true });
    const saved = await ref.get();
    return res.status(200).json({ success: true, created: isNew, data: { id: ref.id, ...saved.data() } });
  } catch (error) {
    console.error("saveCustomer error:", error);
    return res.status(500).json({ error: "客戶資料儲存失敗" });
  }
});
// 業務員自己新增或修改待辦（和 AI 產生的待辦放在同一個 todos collection）
// 沒帶 id = 新增；帶 id = 修改（例如打勾完成、改日期）
exports.saveTodo = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res, { todoId: req.body && req.body.id }))) return;

  try {
    const { id, salespersonId, customerId, task, dueDate, time, priority, isDone } = req.body;

    if (dueDate !== undefined && !DATE_PATTERN.test(dueDate)) {
      return res.status(400).json({ error: "dueDate 格式要是 YYYY-MM-DD" });
    }
    if (priority !== undefined && !PRIORITIES.includes(priority)) {
      return res.status(400).json({ error: "priority 只能是 high / medium / low" });
    }

    if (!id) {
      if (!salespersonId || !task || !dueDate) {
        return res.status(400).json({ error: "新增待辦需要 salespersonId、task、dueDate" });
      }
      const data = {
        salespersonId,
        customerId: customerId || null,
        task,
        dueDate,
        time: time || null,
        priority: priority || "medium",
        isDone: Boolean(isDone),
        source: "manual",
        createdAt: FieldValue.serverTimestamp(),
      };
      const ref = await db.collection("todos").add(data);
      return res.status(200).json({ success: true, data: { id: ref.id, ...data, createdAt: undefined } });
    }

    const ref = db.collection("todos").doc(id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: "找不到這筆待辦" });

    const update = { updatedAt: FieldValue.serverTimestamp() };
    if (task !== undefined) update.task = task;
    if (customerId !== undefined) update.customerId = customerId || null;
    if (dueDate !== undefined) update.dueDate = dueDate;
    if (time !== undefined) update.time = time || null;
    if (priority !== undefined) update.priority = priority;
    if (isDone !== undefined) update.isDone = Boolean(isDone);

    await ref.set(update, { merge: true });
    const saved = await ref.get();
    return res.status(200).json({ success: true, data: { id, ...saved.data() } });
  } catch (error) {
    console.error("saveTodo error:", error);
    return res.status(500).json({ error: "待辦儲存失敗" });
  }
});


// ===== 以下為新增：硬需求標籤、情緒價值標籤、情緒分析、回訪軍師 =====

// 轉成台灣時區的日期字串，例如 2026-10-08
function toTaipeiDate(date) {
  return date.toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
}

function toDateString(timestamp) {
  return timestamp && timestamp.toDate ? toTaipeiDate(timestamp.toDate()) : null;
}


// 業務員手動確認／修正／新增標籤：存成 source: "manual"，之後 AI 分析不會蓋掉
// body: { customerId, type: "hardNeeds" | "emotionalValues", category, value, oldValue? }
// - 確認 AI 的標籤：value = 原本的內容
// - 修正 AI 的標籤：oldValue = 原本的內容，value = 改過的內容
// - 新增：不帶 oldValue
exports.saveCustomerTag = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { customerId, type, category, value, oldValue } = req.body;
    const textField = TAG_TEXT_FIELDS[type];

    if (!customerId) return res.status(400).json({ error: "customerId 是必填欄位" });
    if (!textField) return res.status(400).json({ error: "type 只能是 hardNeeds 或 emotionalValues" });
    if (typeof category !== "string" || category.trim() === "") {
      return res.status(400).json({ error: "category 是必填欄位" });
    }
    if (!CATEGORIES_BY_GROUP[type].includes(category.trim())) {
      return res.status(400).json({
        error: `${type} 的 category 只能是：${CATEGORIES_BY_GROUP[type].join("、")}`,
      });
    }
    if (typeof value !== "string" || value.trim() === "") {
      return res.status(400).json({ error: "value 不能是空的" });
    }

    const customerRef = db.collection("customers").doc(customerId);
    const customerDoc = await customerRef.get();
    if (!customerDoc.exists) return res.status(404).json({ error: "找不到客戶資料" });

    const cat = category.trim();
    const text = value.trim();
    const existing = Array.isArray(customerDoc.data()[type]) ? customerDoc.data()[type] : [];

    // 拿掉要被取代的舊標籤：被修正的那一個、內容相同的重複標籤；單一答案類別（例如預算）整個類別換掉
    const kept = existing.filter((t) => {
      if (!t || t.category !== cat) return true;
      if (SINGLE_VALUE_CATEGORIES.includes(cat)) return false;
      return t[textField] !== text && t[textField] !== oldValue;
    });

    // 如果是確認或修正 AI 的標籤，保留原本的其他欄位（例如 confidence）
    const original = existing.find(
      (t) => t && t.category === cat && (t[textField] === oldValue || t[textField] === text)
    );
    const tag = {
      ...(original || {}),
      category: cat,
      [textField]: text,
      source: "manual",
      // 業務員是確認 AI 的標籤，還是改過內容（AI 摘要頁算標籤正確率用）
      review: oldValue !== undefined && oldValue !== text ? "edited" : "confirmed",
      // 陣列裡不能放 serverTimestamp，所以用字串時間
      updatedAt: new Date().toISOString(),
    };

    const updated = [...kept, tag];
    const update = { [type]: updated };
    // 硬需求改了，前端用的 needs 也要跟著更新
    if (type === "hardNeeds") update.needs = hardNeedsToNeeds(updated);
    await customerRef.set(update, { merge: true });

    return res.status(200).json({ success: true, data: { customerId, ...update } });
  } catch (error) {
    console.error("saveCustomerTag error:", error);
    return res.status(500).json({ error: "標籤儲存失敗" });
  }
});


exports.analyzeInsight = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const body = req.body || {};
    const conversation = await loadConversation(body.conversationId || body.sessionId || null);
    if (conversation.missing) {
      return res.status(404).json({ error: "找不到這筆對話紀錄（conversationId）" });
    }
    const stored = conversation.data || {};
    const conversationText = body.conversationText || stored.conversationText;
    const customerId = body.customerId || stored.customerId || null;

    if (!conversationText) {
      return res.status(400).json({ error: "需要 conversationText（或已轉好文字的 conversationId）" });
    }

    // advisor.js 已經用 normalizeInsight 整理過：類別一定在 tagCategories.js 的清單裡
    const result = await analyzeInsight(conversationText);

    // 有帶 conversationId 就把結果存回那筆對話紀錄
    if (conversation.ref) {
      await conversation.ref.set({ insight: result, insightAt: FieldValue.serverTimestamp() }, { merge: true });
    }

    // 有帶 customerId 就把新標籤併入客戶累積的標籤，並更新最新情緒
    if (customerId) {
      const customerRef = db.collection("customers").doc(customerId);
      const customerDoc = await customerRef.get();
      const current = customerDoc.exists ? customerDoc.data() : {};

      const hardNeeds = mergeTags(current.hardNeeds, result.hard_needs, "value");
      await customerRef.set(
        {
          hardNeeds,
          needs: hardNeedsToNeeds(hardNeeds), // 前端客戶頁用的格式
          emotionalValues: mergeTags(current.emotionalValues, result.emotional_values, "label"),
          concerns: mergeStrings(current.concerns, result.concerns),
          latestEmotion: result.emotion || null,
        },
        { merge: true }
      );
    }

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error("analyzeInsight error:", error);
    return sendError(res, error, "AI 分析失敗，請稍後再試");
  }
});


exports.followUpAdvisor = functions.runWith({ timeoutSeconds: 300 }).https.onRequest(async (req, res) => {
  setCORS(res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (!(await authorize(req, res))) return;

  try {
    const { customerId, salespersonId } = req.body;

    if (!customerId) {
      return res.status(400).json({ error: "customerId 是必填欄位" });
    }

    const [customerDoc, conversationsSnap] = await Promise.all([
      db.collection("customers").doc(customerId).get(),
      db.collection("conversations").where("customerId", "==", customerId).get(),
    ]);

    if (!customerDoc.exists) return res.status(404).json({ error: "找不到客戶資料" });

    // 在程式裡排序（由新到舊），只取最近 5 筆，這樣不用另外建 Firestore 複合索引
    // 只錄音、還沒分析的對話沒有內容可以參考，先排除
    const conversations = conversationsSnap.docs
      .map((doc) => doc.data())
      .filter((c) => c.analysis || c.insight)
      .sort((a, b) => {
        const aTime = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0;
        const bTime = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0;
        return bTime - aTime;
      })
      .slice(0, 5);
    if (conversations.length === 0) {
      return res.status(404).json({ error: "這位客戶還沒有分析過的對話紀錄，無法產生回訪建議" });
    }

    // 只把分析結果交給 AI，不送完整逐字稿，節省免費額度
    const history = conversations.map((c) => ({
      date: toDateString(c.createdAt),
      summary: c.analysis ? c.analysis.summary : null,
      lifecycle_stage: c.analysis ? c.analysis.lifecycle_stage : null,
      close_probability: c.analysis ? c.analysis.close_probability : null,
      insight: c.insight || null,
    }));

    const customerData = customerDoc.data();
    const customer = {
      name: customerData.name || null,
      lifecycleStage: customerData.lifecycleStage || null,
      closeProbability: customerData.closeProbability ?? null,
      lastContactDate: toDateString(customerData.lastContactAt),
      hardNeeds: customerData.hardNeeds || [],
      emotionalValues: customerData.emotionalValues || [],
      concerns: customerData.concerns || [],
      latestEmotion: customerData.latestEmotion || null,
    };

    // 業務員品牌：有傳 salespersonId 就用它，沒有就用客戶資料上的 salespersonId
    const salesperson = await getSalesperson(salespersonId || customerData.salespersonId);
    const brand = salesperson ? salesperson.brand || null : null;

    const today = toTaipeiDate(new Date());
    const result = await followUpAdvisor(customer, history, today, { brand });

    await db.collection("customers").doc(customerId).set(
      {
        followUpAdvice: result,
        followUpAdviceAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error("followUpAdvisor error:", error);
    return sendError(res, error, "回訪建議生成失敗，請稍後再試");
  }
});
