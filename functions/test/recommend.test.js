// 芷璇新增：推薦自家車款 × 對手車款的整理（normalizeRecommendations）
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeRecommendations, normalizeAfterAnalysis } = require("../src/gemini");

const cars = [
  { id: "bmw-x5", brand: "BMW", name: "BMW X5" },
  { id: "bmw-x7", brand: "BMW", name: "BMW X7" },
];

test("normalizeRecommendations：只留自家車、客戶提到的對手排前面、比較要對得上對手", () => {
  const r = normalizeRecommendations(
    {
      rival_cars: [
        { name: "Audi Q7", source: "similar" },
        { name: "Benz GLE", source: "mentioned" },
        { name: "Benz  GLE", source: "similar" }, // 重複（只差空白）
        { name: "Volvo XC90" },
        { name: "Lexus RX" }, // 超過 3 台
      ],
      recommended_cars: [
        {
          car_id: "bmw-x5",
          reason: "同級 GLE",
          comparisons: [
            { rival_car: "Benz GLE", our_pros: ["ADAS 標配"], our_cons: ["尾門選配"], rival_pros: ["內裝豪華"], rival_cons: ["較貴"], pitch: "p", rebuttal: "r" },
            { rival_car: "Benz GLE", our_pros: ["重複的"] },
            { rival_car: "Tesla Model X" }, // 不在對手清單
          ],
        },
        { car_id: "benz-gle", car_name: "Benz GLE" }, // 不在自家清單
        { car_id: "bmw-x7" },
      ],
    },
    cars
  );

  assert.deepEqual(r.rival_cars.map((x) => `${x.name}:${x.source}`), ["Benz GLE:mentioned", "Audi Q7:similar", "Volvo XC90:similar"]);
  assert.deepEqual(r.recommended_cars.map((c) => c.car_name), ["BMW X5", "BMW X7"]);
  const x5 = r.recommended_cars[0];
  assert.equal(x5.comparisons.length, 1);
  assert.deepEqual(x5.comparisons[0].our_cons, ["尾門選配"]);
  assert.equal(x5.comparisons[0].rebuttal, "r");
  assert.deepEqual(r.recommended_cars[1].comparisons, []);
});

test("normalizeAfterAnalysis：沒有推薦資料也不會壞，舊的 competitor_comparison 由第一組比較產生", () => {
  const empty = normalizeAfterAnalysis({}, cars);
  assert.deepEqual(empty.recommended_cars, []);
  assert.deepEqual(empty.rival_cars, []);
  assert.equal(empty.competitor_comparison, null);

  const full = normalizeAfterAnalysis(
    {
      rival_cars: [{ name: "Benz GLE", source: "mentioned" }],
      recommended_cars: [{ car_id: "bmw-x5", comparisons: [{ rival_car: "Benz GLE", our_pros: ["a"], rival_pros: ["b"], pitch: "p" }] }],
    },
    cars
  );
  assert.deepEqual(full.competitor_comparison, { our_car: "BMW X5", rival_car: "Benz GLE", our_strengths: ["a"], rival_strengths: ["b"], pitch: "p" });
});
