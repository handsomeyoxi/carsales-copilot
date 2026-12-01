// 品牌車款目錄（芷璇提出、宥希實作）
// cars 原本只有手動放的 BMW 車款，其他品牌的業務就沒有推薦車款與競品比較，首頁幻燈片也只能寫死
// 這裡在「某個品牌還沒有任何車款」時：
//   1. 請 Gemini 列出這個品牌目前在台灣銷售的車款（車型、起價、特色、用途），存進 cars
//   2. 每台車用維基百科 API 依車名找一張照片，連同作者、授權與來源網址一起存（前端顯示時要標註來源）
// 已經有車款、但還沒有照片的品牌（例如原本手動放的 BMW），只補照片
// 每個品牌只做一次：carCatalogs/{品牌} 記錄做過了沒，避免每次呼叫都重新產生
//
// 注意：AI 產生的價格與規格僅供參考，存的時候標記 source: "ai"，前端應提醒業務員再確認

const MAX_CARS = 12;
const RETRY_AFTER_MS = 10 * 60 * 1000;
const CAR_TYPES = ["轎車", "SUV", "跑車", "掀背車", "旅行車", "MPV", "電動車", "貨卡", "其他"];
const WIKI_API = "https://en.wikipedia.org/w/api.php";
// 維基媒體要求 API 呼叫附上可辨識的 User-Agent
const USER_AGENT = "CarHoldMan/1.0 (CYCU IM graduation project; https://github.com/handsomeyoxi/carsales-copilot)";

// 「BMW」+「X5」→「bmw-x5」；中文車名也保留，只把空白、符號換成「-」
function carId(brand, name) {
  const slug = `${brand}-${name}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 80) || `car-${Date.now()}`;
}

function brandKey(brand) {
  return String(brand).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-") || "unknown";
}

// 車名一律帶上品牌：AI 有時只回「X5」，有時回「BMW X5」
function fullName(brand, name) {
  const n = String(name || "").trim();
  if (!n) return "";
  return n.toLowerCase().startsWith(String(brand).toLowerCase()) ? n : `${brand} ${n}`;
}

// 整理 Gemini 回傳的車款清單：補品牌、去重複、限制數量、欄位型別固定
function normalizeCatalog(raw, brand) {
  const list = Array.isArray(raw?.cars) ? raw.cars : Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const cars = [];
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const name = fullName(brand, c.name);
    if (!name) continue;
    const id = carId(brand, name.slice(String(brand).length).trim() || name);
    if (seen.has(id)) continue;
    seen.add(id);
    const price = Number(c.priceFrom ?? c.price_from);
    cars.push({
      id,
      brand,
      name,
      type: CAR_TYPES.includes(c.type) ? c.type : "其他",
      priceFrom: Number.isFinite(price) && price > 0 ? Math.round(price) : null,
      features: (Array.isArray(c.features) ? c.features : []).map(String).filter(Boolean).slice(0, 4),
      usage: typeof c.usage === "string" ? c.usage : "",
      source: "ai",
    });
    if (cars.length >= MAX_CARS) break;
  }
  return cars;
}

function catalogPrompt(brand) {
  return `
你是台灣汽車市場的資料助理。請列出「${brand}」這個品牌目前在台灣有販售的新車車款，最多 ${MAX_CARS} 款，以銷量較好、業務員最常介紹的車款優先。

【規則】
1. name 用台灣常見的車款名稱（例如 BMW X5、Toyota RAV4），不要寫年份與細部車型等級。
2. type 只能是：${CAR_TYPES.join(" / ")}。
3. priceFrom 是台灣新車建議售價的大約起價，單位「萬元」，整數；不確定就填 null，不要亂猜。
4. features 列 2～3 個這台車最常被拿來介紹的特色（每個 12 字內）。
5. usage 用一句話說適合哪種客戶（例如：家庭、通勤、商務）。
6. 只列這個品牌自己的車，不可以列其他品牌；這個品牌在台灣沒有販售就回傳空陣列。
7. 全部使用繁體中文（車名可以保留英文）。

只回傳 JSON：
{ "cars": [ { "name": "車款名稱", "type": "SUV", "priceFrom": 300, "features": ["特色"], "usage": "適合的客戶" } ] }
`.trim();
}

async function generateCatalog(brand, askGemini) {
  const raw = await askGemini(catalogPrompt(brand));
  return normalizeCatalog(raw, brand);
}

// ---------- 維基百科照片 ----------

const stripHtml = (html) =>
  String(html || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

async function wikiGet(params, fetchImpl) {
  const url = `${WIKI_API}?${new URLSearchParams({ format: "json", formatversion: "2", origin: "*", ...params })}`;
  const res = await fetchImpl(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);
  return res.json();
}

// 搜尋結果的頁面標題要跟車名對得上，避免抓到不相關的照片（例如搜「Kia EV3」卻跑到別台車）
function titleMatches(title, brand, name) {
  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const model = norm(name.slice(String(brand).length) || name);
  const t = norm(title);
  return model.length > 0 && t.includes(model);
}

/**
 * 依車名找維基百科的照片
 * 回傳 { url, thumbUrl, pageUrl, pageTitle, fileUrl, artist, license, credit }；找不到回傳 null
 */
async function findCarImage(brand, name, fetchImpl = fetch) {
  const search = await wikiGet(
    {
      action: "query",
      generator: "search",
      gsrsearch: `${name} car`,
      gsrlimit: "3",
      prop: "pageimages|info",
      piprop: "thumbnail|original|name",
      pithumbsize: "800",
      inprop: "url",
    },
    fetchImpl
  );
  const pages = (search?.query?.pages || []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const page = pages.find((p) => p.pageimage && (p.thumbnail || p.original) && titleMatches(p.title, brand, name));
  if (!page) return null;

  // 照片的作者與授權（Wikimedia Commons 的檔案資訊）
  let fileUrl = `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(page.pageimage)}`;
  let artist = "";
  let license = "";
  try {
    const info = await wikiGet(
      { action: "query", titles: `File:${page.pageimage}`, prop: "imageinfo", iiprop: "url|extmetadata" },
      fetchImpl
    );
    const ii = info?.query?.pages?.[0]?.imageinfo?.[0];
    if (ii) {
      fileUrl = ii.descriptionurl || fileUrl;
      artist = stripHtml(ii.extmetadata?.Artist?.value);
      license = stripHtml(ii.extmetadata?.LicenseShortName?.value);
    }
  } catch {
    // 拿不到作者資訊不影響照片本身，前端至少會顯示來源連結
  }

  return {
    url: page.original?.source || page.thumbnail.source,
    thumbUrl: page.thumbnail?.source || page.original.source,
    pageTitle: page.title,
    pageUrl: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title)}`,
    fileUrl,
    artist,
    license,
    credit: ["Wikimedia Commons", artist, license].filter(Boolean).join("・"),
  };
}

// 一次最多同時查 4 台，避免對維基百科發太多請求
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------- 確保品牌有車款目錄 ----------

const running = new Map(); // 同一台機器同時有好幾個請求時，只做一次

/**
 * 確保這個品牌在 cars 裡有車款（含照片）；回傳這個品牌的車款
 * deps：{ db, FieldValue, askGemini, fetchImpl }
 * 任何一步失敗都不會丟錯：最多就是沒有車款或沒有照片，不影響呼叫它的 API
 */
async function ensureBrandCatalog(brand, deps) {
  const name = String(brand || "").trim();
  if (!name) return [];
  const key = brandKey(name);
  if (!running.has(key)) {
    running.set(key, buildCatalog(name, key, deps).finally(() => running.delete(key)));
  }
  return running.get(key);
}

async function loadCars(db, brand) {
  const snap = await db.collection("cars").where("brand", "==", brand).get();
  return snap.docs.map((doc) => ({ car_id: doc.id, ...doc.data() }));
}

async function buildCatalog(brand, key, { db, FieldValue, askGemini, fetchImpl = fetch }) {
  const markerRef = db.collection("carCatalogs").doc(key);
  try {
    const marker = await markerRef.get();
    let cars = await loadCars(db, brand);
    const m = marker.exists ? marker.data() : null;
    if (m && m.status === "done") return cars;
    // 上次失敗（例如 Gemini 忙線）：10 分鐘內不重試，避免每個請求都卡在這裡
    const failedAt = m && m.status === "failed" && m.failedAt && m.failedAt.toMillis ? m.failedAt.toMillis() : 0;
    if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return cars;

    let generated = 0;
    if (cars.length === 0) {
      const list = await generateCatalog(brand, askGemini);
      const batch = db.batch();
      for (const { id, ...car } of list) {
        batch.set(db.collection("cars").doc(id), { ...car, createdAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      await batch.commit();
      generated = list.length;
      cars = await loadCars(db, brand);
    }

    // 沒有照片的車補照片（找不到就記下來，下次不再找）
    const missing = cars.filter((c) => !c.image && !c.imageCheckedAt);
    let found = 0;
    await mapLimit(missing, 4, async (car) => {
      let image = null;
      try {
        image = await findCarImage(brand, fullName(brand, car.name), fetchImpl);
      } catch (error) {
        console.warn(`[catalog] ${car.name} 找照片失敗：${error.message}`);
      }
      const update = { imageCheckedAt: FieldValue.serverTimestamp() };
      if (image) {
        update.image = image;
        found++;
      }
      await db.collection("cars").doc(car.car_id).set(update, { merge: true });
    });

    await markerRef.set(
      { brand, status: "done", generated, imagesFound: found, updatedAt: FieldValue.serverTimestamp() },
      { merge: true }
    );
    console.log(`[catalog] ${brand}：產生 ${generated} 台，補上 ${found} 張照片`);
    return loadCars(db, brand);
  } catch (error) {
    // Gemini 忙線等問題：先回傳目前有的車款，marker 沒寫 done，下次呼叫會再試
    console.error(`[catalog] ${brand} 建立車款目錄失敗：`, error.message);
    try {
      await markerRef.set({ brand, status: "failed", error: String(error.message).slice(0, 200), failedAt: FieldValue.serverTimestamp() }, { merge: true });
    } catch {
      // 記錄失敗也沒關係
    }
    try {
      return await loadCars(db, brand);
    } catch {
      return [];
    }
  }
}

module.exports = {
  ensureBrandCatalog,
  // 匯出給測試用
  normalizeCatalog,
  findCarImage,
  carId,
  fullName,
  titleMatches,
};
