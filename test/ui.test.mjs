import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html);
assert.ok(script, "inline module script not found");

function createElement(initial = {}) {
  return {
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
    setAttribute() {},
    focus() {},
    ...initial,
  };
}

function createUi(responses) {
  const elements = {
    "#triage-form": createElement(),
    "#message": createElement(),
    "#submit": createElement(),
    "#form-error": createElement({ hidden: true }),
    "#status": createElement(),
    "#result": createElement(),
    "#result-placeholder": createElement(),
    "#ready-result": createElement({ hidden: true }),
    "#manual-result": createElement({ hidden: true }),
    "#topic": createElement(),
    "#draft": createElement(),
  };

  let request = 0;
  async function fetchMock() {
    const response = responses[request++];
    if (response === undefined) throw new Error("unexpected fetch call");
    if (response instanceof Error) throw response;
    return response;
  }

  const document = {
    querySelector(selector) {
      const element = elements[selector];
      assert.ok(element, `unknown selector: ${selector}`);
      return element;
    },
  };

  // Run the real page script, with only document and fetch replaced.
  new Function("document", "fetch", script[1])(document, fetchMock);

  return {
    elements,
    submit: elements["#triage-form"].listeners.submit,
  };
}

function ready(draft) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { status: "ready", topic: "delivery", draft };
    },
  };
}

function manualReview() {
  return {
    ok: true,
    status: 200,
    async json() {
      return { status: "manual_review", topic: null, draft: null };
    },
  };
}

const event = { preventDefault() {} };

test("после manual_review старый черновик исчезает", async () => {
  const ui = createUi([ready("Старый черновик"), manualReview()]);
  const message = ui.elements["#message"];
  const draft = ui.elements["#draft"];

  message.value = "Когда будет доставка?";
  await ui.submit(event);
  assert.equal(draft.textContent, "Старый черновик");
  assert.equal(ui.elements["#ready-result"].hidden, false);

  message.value = "Заявка [error]";
  await ui.submit(event);

  assert.equal(draft.textContent, "");
  assert.equal(ui.elements["#topic"].textContent, "");
  assert.equal(ui.elements["#ready-result"].hidden, true);
  assert.equal(ui.elements["#manual-result"].hidden, false);
  assert.equal(ui.elements["#result-placeholder"].hidden, true);
  assert.match(ui.elements["#status"].textContent, /ручной разбор/);
});

test("после сетевой ошибки старый черновик исчезает", async () => {
  const ui = createUi([ready("Старый черновик"), new Error("network down")]);
  const message = ui.elements["#message"];

  message.value = "Когда будет доставка?";
  await ui.submit(event);
  assert.equal(ui.elements["#draft"].textContent, "Старый черновик");

  message.value = "Заявка без сети";
  await ui.submit(event);

  assert.equal(ui.elements["#draft"].textContent, "");
  assert.equal(ui.elements["#topic"].textContent, "");
  assert.equal(ui.elements["#ready-result"].hidden, true);
  assert.equal(ui.elements["#manual-result"].hidden, false);
});
