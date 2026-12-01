// 品牌車款目錄：Gemini 產生車款清單、維基百科補照片（不連網路，用假的 fetch 與假的資料庫）
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeCatalog, findCarImage, carId, fullName, titleMatches, ensureBrandCatalog } = require("../src/catalog");

test("normalizeCatalog：補品牌、去重複、型別固定", () => {
  const cars = normalizeCatalog(
    {
      cars: [
        { name: "RAV4", type: "SUV", priceFrom: "105.6", features: ["油電", "四驅", "大空間", "安全", "多的"], usage: "家庭" },
        { name: "Toyota RAV4", type: "SUV" }, // 重複
        { name: "Corolla Cross", type: "跨界車", priceFrom: null },
        { name: "" },
        "壞掉的資料",
      ],
    },
    "Toyota"
  );
  assert.deepEqual(cars.map((c) => [c.id, c.name, c.type, c.priceFrom]), [
    ["toyota-rav4", "Toyota RAV4", "SUV", 106],
    ["toyota-corolla-cross", "Toyota Corolla Cross", "其他", null],
  ]);
  assert.equal(cars[0].features.length, 4);
  assert.equal(cars[0].source, "ai");
  assert.equal(carId("BMW", "X5"), "bmw-x5"); // 跟原本手動放的 BMW 車款 id 一樣
  assert.equal(fullName("BMW", "BMW i4"), "BMW i4");
});

test("titleMatches：頁面標題要對得上車款", () => {
  assert.ok(titleMatches("BMW X5", "BMW", "BMW X5"));
  assert.ok(titleMatches("Toyota RAV4 (XA50)", "Toyota", "Toyota RAV4"));
  assert.ok(!titleMatches("BMW X3", "BMW", "BMW X5"));
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const body = u.searchParams.get("generator") === "search" ? routes.search : routes.file;
    return { ok: true, json: async () => body };
  };
  impl.calls = calls;
  return impl;
}

test("findCarImage：取照片、作者、授權與來源", async () => {
  const fetchImpl = fakeFetch({
    search: {
      query: {
        pages: [
          { index: 2, title: "BMW X3", pageimage: "X3.jpg", thumbnail: { source: "t3" }, fullurl: "u3" },
          { index: 1, title: "BMW X5", pageimage: "X5.jpg", thumbnail: { source: "t5" }, original: { source: "o5" }, fullurl: "https://en.wikipedia.org/wiki/BMW_X5" },
        ],
      },
    },
    file: {
      query: {
        pages: [
          {
            imageinfo: [
              {
                descriptionurl: "https://commons.wikimedia.org/wiki/File:X5.jpg",
                extmetadata: { Artist: { value: '<a href="x">Alexander Migl</a>' }, LicenseShortName: { value: "CC BY-SA 4.0" } },
              },
            ],
          },
        ],
      },
    },
  });
  const img = await findCarImage("BMW", "BMW X5", fetchImpl);
  assert.equal(img.url, "o5");
  assert.equal(img.thumbUrl, "t5");
  assert.equal(img.pageUrl, "https://en.wikipedia.org/wiki/BMW_X5");
  assert.equal(img.artist, "Alexander Migl");
  assert.equal(img.license, "CC BY-SA 4.0");
  assert.equal(img.credit, "Wikimedia Commons・Alexander Migl・CC BY-SA 4.0");
});

test("findCarImage：找不到對得上的頁面就回傳 null", async () => {
  const fetchImpl = fakeFetch({ search: { query: { pages: [{ index: 1, title: "Sport utility vehicle", pageimage: "a.jpg", thumbnail: { source: "t" } }] } } });
  assert.equal(await findCarImage("Kia", "Kia EV3", fetchImpl), null);
});

// 最小的假 Firestore：只實作 catalog.js 用到的部分
function fakeDb() {
  const store = new Map(); // "col/id" -> data
  const docRef = (col, id) => ({
    id,
    get: async () => ({ exists: store.has(`${col}/${id}`), data: () => store.get(`${col}/${id}`) }),
    set: async (data, opt) => store.set(`${col}/${id}`, opt && opt.merge ? { ...(store.get(`${col}/${id}`) || {}), ...data } : data),
  });
  return {
    store,
    collection: (col) => ({
      doc: (id) => docRef(col, id),
      where: (field, _op, value) => ({
        get: async () => ({
          docs: [...store.entries()]
            .filter(([k, v]) => k.startsWith(`${col}/`) && v[field] === value)
            .map(([k, v]) => ({ id: k.split("/")[1], data: () => v })),
        }),
      }),
    }),
    batch: () => {
      const ops = [];
      return { set: (ref, data, opt) => ops.push(() => ref.set(data, opt)), commit: async () => { for (const op of ops) await op(); } };
    },
  };
}
const FieldValue = { serverTimestamp: () => ({ toMillis: () => Date.now() }) };

test("ensureBrandCatalog：沒有車款的品牌產生清單並補照片，只做一次", async () => {
  const db = fakeDb();
  let asked = 0;
  const askGemini = async () => {
    asked++;
    return { cars: [{ name: "RAV4", type: "SUV", priceFrom: 106 }, { name: "Altis", type: "轎車", priceFrom: 75 }] };
  };
  const fetchImpl = fakeFetch({
    search: { query: { pages: [{ index: 1, title: "Toyota RAV4", pageimage: "R.jpg", thumbnail: { source: "t" }, fullurl: "p" }] } },
    file: { query: { pages: [{ imageinfo: [{ descriptionurl: "f", extmetadata: {} }] }] } },
  });

  const cars = await ensureBrandCatalog("Toyota", { db, FieldValue, askGemini, fetchImpl });
  assert.deepEqual(cars.map((c) => c.name).sort(), ["Toyota Altis", "Toyota RAV4"]);
  assert.equal(cars.find((c) => c.name === "Toyota RAV4").image.thumbUrl, "t");
  assert.equal(cars.find((c) => c.name === "Toyota Altis").image, undefined); // 標題對不上，不放照片
  assert.equal(db.store.get("carCatalogs/toyota").status, "done");

  await ensureBrandCatalog("Toyota", { db, FieldValue, askGemini, fetchImpl });
  assert.equal(asked, 1); // 第二次不會再叫 Gemini
});

test("ensureBrandCatalog：已有車款的品牌只補照片，不叫 Gemini", async () => {
  const db = fakeDb();
  db.store.set("cars/bmw-x5", { brand: "BMW", name: "BMW X5" });
  const askGemini = async () => { throw new Error("不該呼叫"); };
  const fetchImpl = fakeFetch({
    search: { query: { pages: [{ index: 1, title: "BMW X5", pageimage: "X5.jpg", thumbnail: { source: "t5" } }] } },
    file: { query: { pages: [] } },
  });
  const cars = await ensureBrandCatalog("BMW", { db, FieldValue, askGemini, fetchImpl });
  assert.equal(cars[0].image.thumbUrl, "t5");
});

test("ensureBrandCatalog：Gemini 失敗不丟錯，記成 failed", async () => {
  const db = fakeDb();
  const askGemini = async () => { throw new Error("503"); };
  const cars = await ensureBrandCatalog("Kia", { db, FieldValue, askGemini, fetchImpl: fakeFetch({}) });
  assert.deepEqual(cars, []);
  assert.equal(db.store.get("carCatalogs/kia").status, "failed");
});
