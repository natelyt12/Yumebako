import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Resolve Vite root-relative `/src/...` imports and stub `.css` imports in Node
if (typeof module.registerHooks === "function") {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("/src/")) {
        const resolved = pathToFileURL(path.join(ROOT, specifier.slice(1))).href;
        return { url: resolved, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.endsWith(".css")) {
        return { format: "module", source: "", shortCircuit: true };
      }
      if (url.includes(".svg") || url.includes("?raw")) {
        return {
          format: "module",
          source: 'export default "";',
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
}

// Install minimal DOM globals via jsdom before importing UI modules
const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.NodeList = dom.window.NodeList;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.Event = dom.window.Event;

const { MenuNavigator } = await import("../src/core/ui/menuNavigator.js");
const { createDirtyGuard } = await import("../src/core/ui/dirtyGuard.js");

function createFixture() {
  const viewport = document.createElement("div");
  const defaultView = document.createElement("div");
  const secondaryView = document.createElement("div");
  const body = document.createElement("div");
  body.className = "nav_body";
  secondaryView.appendChild(body);
  viewport.append(defaultView, secondaryView);
  document.body.appendChild(viewport);
  return { viewport, defaultView, secondaryView, body };
}

test("MenuNavigator: open, back, toggle, and direction attributes", () => {
  const { viewport, defaultView, secondaryView } = createFixture();
  const events = [];

  const nav = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    direction: "right",
    transitionMs: 10,
    onOpen: () => events.push("open"),
    onClose: () => events.push("close"),
  });

  assert.equal(nav.isOpen, false);
  assert.equal(viewport.getAttribute("data-nav-open"), "false");
  assert.equal(defaultView.getAttribute("data-nav-state"), "active");
  assert.equal(secondaryView.getAttribute("data-nav-state"), "inactive");

  nav.open({ direction: "bottom" });
  assert.equal(nav.isOpen, true);
  assert.equal(viewport.getAttribute("data-nav-open"), "true");
  assert.equal(defaultView.getAttribute("data-nav-state"), "receded");
  assert.equal(secondaryView.getAttribute("data-nav-state"), "active");
  assert.equal(secondaryView.getAttribute("data-nav-direction"), "bottom");
  assert.equal(secondaryView.getAttribute("data-nav-content-visible"), "true");

  nav.toggle();
  assert.equal(nav.isOpen, false);
  assert.equal(viewport.getAttribute("data-nav-open"), "false");
  assert.equal(defaultView.getAttribute("data-nav-state"), "active");
  assert.equal(secondaryView.getAttribute("data-nav-state"), "inactive");
  assert.deepEqual(events, ["open", "close"]);

  nav.destroy();
  viewport.remove();
});

test("MenuNavigator: binds triggers/backTriggers and unbinds on destroy", () => {
  const { viewport, defaultView, secondaryView } = createFixture();
  const openBtn = document.createElement("button");
  const backBtn = document.createElement("button");
  defaultView.appendChild(openBtn);
  secondaryView.appendChild(backBtn);

  const nav = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    triggers: openBtn,
    backTriggers: backBtn,
    transitionMs: 10,
  });

  openBtn.click();
  assert.equal(nav.isOpen, true);

  backBtn.click();
  assert.equal(nav.isOpen, false);

  nav.destroy();
  openBtn.click();
  assert.equal(nav.isOpen, false);

  viewport.remove();
});

test("MenuNavigator: nested navigators isolate state, bubble size, and step back via backDeepest", () => {
  const outerHost = document.createElement("div");
  document.body.appendChild(outerHost);

  const vp0 = document.createElement("div");
  const d0 = document.createElement("div");
  const s0 = document.createElement("div");
  vp0.append(d0, s0);
  outerHost.appendChild(vp0);

  // s0 acts as BOTH secondaryView of nav0 AND viewport of nav1
  const d1 = document.createElement("div");
  const s1 = document.createElement("div");
  s0.append(d1, s1);

  const nav0 = new MenuNavigator({
    viewport: vp0,
    defaultView: d0,
    secondaryView: s0,
    sizeTarget: outerHost,
    transitionMs: 10,
  });

  const nav1 = new MenuNavigator({
    viewport: s0,
    defaultView: d1,
    secondaryView: s1,
    transitionMs: 10,
  });

  // Level 1 opens with 420px
  nav0.open({ width: "420px" });
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "420px");
  assert.equal(nav0.isOpen, true);
  assert.equal(nav1.isOpen, false);

  // Level 2 opens wider (580px) -> bubbles up to outerHost
  nav1.open({ width: "580px" });
  assert.equal(nav1.isOpen, true);
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "580px");

  // Level 2 resizes narrower (280px) -> bubbles up to outerHost
  nav1.setSize({ width: "280px" });
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "280px");

  // backDeepest() steps back Level 2 -> Level 1 and restores 420px
  nav0.backDeepest();
  assert.equal(nav1.isOpen, false);
  assert.equal(nav0.isOpen, true);
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "420px");

  // backDeepest() again closes Level 1 and clears --nav-active-width
  nav0.backDeepest();
  assert.equal(nav0.isOpen, false);
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "");

  // Closing outer while inner is open cascades close to inner and clears size
  nav0.open({ width: "420px" });
  nav1.open({ width: "600px" });
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "600px");

  nav0.back(true);
  assert.equal(nav0.isOpen, false);
  assert.equal(nav1.isOpen, false);
  assert.equal(outerHost.style.getPropertyValue("--nav-active-width"), "");

  nav1.destroy();
  nav0.destroy();
  outerHost.remove();
});

test("MenuNavigator: clearOnClose clears contentTarget after exit transition", async () => {
  const { viewport, defaultView, secondaryView, body } = createFixture();
  let exited = false;

  const nav = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    clearOnClose: true,
    transitionMs: 15,
    onExited: () => {
      exited = true;
    },
  });

  nav.open({ content: "<p>Hello</p>" });
  assert.equal(body.innerHTML, "<p>Hello</p>");

  nav.back();
  // DOM survives while sliding out
  assert.equal(body.innerHTML, "<p>Hello</p>");

  await new Promise((r) => setTimeout(r, 35));
  assert.equal(exited, true);
  assert.equal(body.innerHTML, "");

  nav.destroy();
  viewport.remove();
});

test("createDirtyGuard: 2-step close confirmation, indicator dot, and force bypass", async () => {
  const { viewport, defaultView, secondaryView } = createFixture();
  const dot = document.createElement("span");
  let warnCount = 0;
  let cancelCount = 0;

  const guard = createDirtyGuard({
    indicatorEl: dot,
    timeoutMs: 40,
    onWarn: () => warnCount++,
    onCancel: () => cancelCount++,
  });

  const nav = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    transitionMs: 10,
    onBeforeClose: () => guard.canClose(),
    onClose: () => guard.reset(),
  });

  nav.open();
  guard.setDirty(true);
  assert.equal(dot.style.display, "inline-block");

  // 1st close attempt blocked with warning
  assert.equal(nav.back(), false);
  assert.equal(nav.isOpen, true);
  assert.equal(warnCount, 1);
  assert.equal(cancelCount, 0);

  // Wait for confirmation window to expire -> next close should warn again
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(nav.back(), false);
  assert.equal(warnCount, 2);

  // 2nd close attempt within window succeeds and calls onCancel
  assert.equal(nav.back(), true);
  assert.equal(nav.isOpen, false);
  assert.equal(cancelCount, 1);
  assert.equal(dot.style.display, "none");

  // Force close bypasses guard
  nav.open();
  guard.setDirty(true);
  assert.equal(nav.back(true), true);
  assert.equal(nav.isOpen, false);
  assert.equal(dot.style.display, "none");

  guard.destroy();
  nav.destroy();
  viewport.remove();
});

test("MenuNavigator: freezes defaultView width on open and secondaryView width on back, restoring after exit", async () => {
  const { viewport, defaultView, secondaryView } = createFixture();
  defaultView.getBoundingClientRect = () => ({ width: 420, height: 600 });
  secondaryView.getBoundingClientRect = () => ({ width: 580, height: 600 });

  const nav = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    direction: "right",
    transitionMs: 15,
  });

  nav.open({ width: "580px" });
  assert.equal(defaultView.style.width, "420px");
  assert.equal(defaultView.style.minWidth, "420px");
  assert.equal(secondaryView.style.width, "");

  nav.back();
  assert.equal(defaultView.style.width, "420px");
  assert.equal(secondaryView.style.width, "580px");

  await new Promise((r) => setTimeout(r, 35));
  assert.equal(defaultView.style.width, "");
  assert.equal(secondaryView.style.width, "");

  nav.destroy();
  viewport.remove();
});
