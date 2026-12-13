import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTriageServer } from "../server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createTriageServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
});

async function post(body, { raw = false } = {}) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("невалидный ввод возвращает 400 invalid_input", async (t) => {
  const cases = [
    ["пустая строка", { text: "" }],
    ["только пробелы", { text: "   \n\t " }],
    ["поле отсутствует", {}],
    ["text передан числом", { text: 42 }],
    ["text равен null", { text: null }],
    ["text передан массивом", { text: ["доставка"] }],
    ["text передан boolean", { text: true }],
    ["text передан объектом", { text: { value: "доставка" } }],
    ["JSON передан массивом", []],
    ["JSON равен null", null],
  ];

  for (const [name, payload] of cases) {
    await t.test(name, async () => {
      const result = await post(payload);
      assert.equal(result.status, 400);
      assert.deepEqual(result.body, { status: "invalid_input" });
    });
  }

  await t.test("битый JSON", async () => {
    const result = await post('{"text":', { raw: true });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { status: "invalid_input" });
  });

  await t.test("пустое тело", async () => {
    const result = await post("", { raw: true });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { status: "invalid_input" });
  });
});

test("корректный ответ модели возвращает ready, тему и непустой черновик", async () => {
  const result = await post({ text: "Здравствуйте, когда будет доставка заказа?" });

  assert.equal(result.status, 200);
  assert.equal(result.body.status, "ready");
  assert.equal(result.body.topic, "delivery");
  assert.equal(typeof result.body.draft, "string");
  assert.notEqual(result.body.draft.trim(), "");
  assert.deepEqual(Object.keys(result.body).sort(), ["draft", "status", "topic"]);
});

test("тема pricing определяется имитатором без изменений в mock-ai", async () => {
  const result = await post({ text: "Какая стоимость заказа?" });

  assert.equal(result.status, 200);
  assert.equal(result.body.status, "ready");
  assert.equal(result.body.topic, "pricing");
});

test("тема other используется для нейтрального текста", async () => {
  const result = await post({ text: "Вопрос по заказу" });

  assert.equal(result.status, 200);
  assert.equal(result.body.status, "ready");
  assert.equal(result.body.topic, "other");
});

test("сбои модели возвращают manual_review с очищенными полями", async (t) => {
  const cases = [
    ["ошибка провайдера", "[error]"],
    ["ответ не JSON", "[bad-json]"],
    ["недопустимая тема", "[bad-topic]"],
    ["пустой черновик", "[empty-draft]"],
  ];

  for (const [name, marker] of cases) {
    await t.test(name, async () => {
      const result = await post({ text: `Заявка ${marker}` });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, {
        status: "manual_review",
        topic: null,
        draft: null,
      });
    });
  }
});

test("таймаут модели срабатывает за 300 мс, а не ждёт 1200 мс имитатора", async () => {
  const started = performance.now();
  const result = await post({ text: "Заявка [timeout]" });
  const elapsed = performance.now() - started;

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    status: "manual_review",
    topic: null,
    draft: null,
  });
  assert.ok(elapsed >= 250, `ответ пришёл слишком быстро: ${Math.round(elapsed)} мс`);
  assert.ok(elapsed < 900, `ответ занял ${Math.round(elapsed)} мс`);
});
