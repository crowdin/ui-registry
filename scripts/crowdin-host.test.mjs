import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

// The bridge keeps its store at module level, so every test loads its own copy
let copy = 0;
const loadBridge = () => import(`../registry/crowdin/crowdin-host.ts?copy=${copy++}`);

function fakeHost({ theme = "light", variables = {} } = {}) {
  const state = { theme, variables, themeCalls: 0, listeners: [] };
  const style = new Map();
  globalThis.document = {
    documentElement: {
      style: {
        setProperty: (name, value) => style.set(name, value),
        removeProperty: (name) => style.delete(name),
      },
    },
  };
  const AP = {
    getTheme: (callback) => {
      state.themeCalls++;
      callback(state.theme);
    },
    getCssVariables: (callback) => callback(state.variables),
    events: {
      on: (event, callback) => state.listeners.push({ event, callback }),
    },
  };
  globalThis.window = { AP };
  return {
    state,
    style,
    AP,
    change(next) {
      Object.assign(state, next);
      for (const { callback } of state.listeners) callback();
    },
  };
}

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
  mock.timers.reset();
});

test("all subscribers share one host call and one host listener", async () => {
  const host = fakeHost({ theme: "dark" });
  const bridge = await loadBridge();
  const first = [];
  const second = [];

  bridge.subscribeCrowdinTheme((mode) => first.push(mode));
  bridge.subscribeCrowdinTheme((mode) => second.push(mode));
  assert.equal(host.state.themeCalls, 1);
  assert.deepEqual(
    host.state.listeners.map(({ event }) => event),
    ["theme.changed"],
  );
  assert.equal(bridge.getCrowdinThemeMode(), "dark");

  host.change({ theme: "light" });
  assert.deepEqual(first, ["dark", "light"]);
  assert.deepEqual(second, ["light"]);
});

test("the mode is unknown until the host answers", async () => {
  fakeHost();
  delete globalThis.window.AP;
  const bridge = await loadBridge();

  assert.equal(bridge.getCrowdinThemeMode(), undefined);
});

test("onCrowdinTheme reports the mode now and on each change, until cancelled", async () => {
  const host = fakeHost({ theme: "dark" });
  const bridge = await loadBridge();
  const early = [];
  const late = [];

  bridge.onCrowdinTheme((mode) => early.push(mode));
  const cancel = bridge.onCrowdinTheme((mode) => late.push(mode));
  assert.deepEqual(early, ["dark"]);
  assert.deepEqual(late, ["dark"]);

  host.change({ theme: "light" });
  cancel();
  host.change({ theme: "dark" });
  assert.deepEqual(early, ["dark", "light", "dark"]);
  assert.deepEqual(late, ["dark", "light"]);
});

test("the host palette follows the host, and a variable the host drops is removed", async () => {
  const host = fakeHost({
    variables: { "--crowdin-body-bg": "#fff", "--color-primary": "#000", "--other": "1" },
  });
  const bridge = await loadBridge();

  bridge.subscribeCrowdinTheme(() => {});
  assert.deepEqual(Object.fromEntries(host.style), {
    "--crowdin-body-bg": "#fff",
    "--color-primary": "#000",
  });

  host.change({ theme: "dark", variables: { "--crowdin-body-bg": "#2c3139" } });
  assert.deepEqual(Object.fromEntries(host.style), { "--crowdin-body-bg": "#2c3139" });
});

test("the bridge waits for a host that loads after the app", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost({ theme: "dark" });
  delete globalThis.window.AP;
  const bridge = await loadBridge();
  const modes = [];

  bridge.subscribeCrowdinTheme((mode) => modes.push(mode));
  mock.timers.tick(250);
  assert.deepEqual(modes, []);

  globalThis.window.AP = host.AP;
  mock.timers.tick(250);
  assert.deepEqual(modes, ["dark"]);
});

test("outside the Crowdin iframe the bridge stops probing and never fires", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost({ theme: "dark" });
  delete globalThis.window.AP;
  const bridge = await loadBridge();
  const modes = [];

  bridge.subscribeCrowdinTheme((mode) => modes.push(mode));
  // Each probe arms the next one, so the clock moves one probe at a time
  for (let probe = 0; probe < 40; probe++) mock.timers.tick(250);
  globalThis.window.AP = host.AP;
  for (let probe = 0; probe < 40; probe++) mock.timers.tick(250);
  assert.deepEqual(modes, []);
});

test("a subscriber that comes after the bridge gave up probes again", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const host = fakeHost({ theme: "dark" });
  delete globalThis.window.AP;
  const bridge = await loadBridge();
  const early = [];
  const late = [];

  bridge.subscribeCrowdinTheme((mode) => early.push(mode));
  for (let probe = 0; probe < 40; probe++) mock.timers.tick(250);
  globalThis.window.AP = host.AP;
  bridge.subscribeCrowdinTheme((mode) => late.push(mode));
  assert.deepEqual(early, ["dark"]);
  assert.deepEqual(late, ["dark"]);
});

test("without a window, a subscription does nothing", async () => {
  const bridge = await loadBridge();

  const cancel = bridge.subscribeCrowdinTheme(() => {});
  cancel();
  assert.equal(bridge.getCrowdinThemeMode(), undefined);
});
