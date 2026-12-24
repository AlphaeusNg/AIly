import { expect, test } from "@playwright/test";
import { defaultState } from "../../apps/web/js/store.js";

function todayLocal() {
  const date = new Date();
  const part = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

function readyTodayState() {
  const state = defaultState();
  Object.keys(state.tutorial.chapters).forEach((id) => {
    state.tutorial.chapters[id] = "done";
  });
  state.targets = [{
    id: "target-1",
    title: "Boot target",
    status: "active",
    softCapacityHours: 4,
    metrics: [{
      id: "metric-1",
      name: "Items",
      unit: "items",
      baseline: 0,
      current: 1,
      target: 10,
    }],
  }];
  state.commitments = [{
    id: "commit-1",
    targetId: "target-1",
    planDate: todayLocal(),
    text: "First Today item",
    estimateMin: 30,
    mustKeep: false,
    priority: 0,
    status: "pending",
  }];
  state.ui.tab = "today";
  state.ui.tutorialOpen = false;
  state.ui.installBannerDismissed = true;
  state.ui.lastCheckInDate = todayLocal();
  state.ui.checkInOpen = false;
  return state;
}

test.beforeEach(async ({ page }) => {
  const seed = readyTodayState();
  seed.targets.push({
    ...seed.targets[0],
    id: "target-2",
    title: "Second target",
    metrics: [{ ...seed.targets[0].metrics[0], id: "metric-2" }],
  });
  await page.addInitScript((state) => {
    localStorage.setItem("aily.v1.state", JSON.stringify(state));
    window.todayPanelRenderCount = 0;
    const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    Object.defineProperty(Element.prototype, "innerHTML", {
      ...innerHTML,
      set(value) {
        innerHTML.set.call(this, value);
        if (this.id === "panel-today") window.todayPanelRenderCount += 1;
      },
    });
  }, seed);
});

async function fillDraft(page, delayed = false) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toHaveClass(/app-ready/);
  if (!delayed) await page.waitForFunction(() => window.todayPanelRenderCount >= 2);
  const toggle = page.locator("#add-to-plan-toggle");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await page.locator("#new-commit-text").fill("Finish the outline");
  await page.locator("#new-commit-min").fill("15");
  await page.locator("#new-commit-target").selectOption("target-2");
  await page.locator("#new-commit-keep").check();
}

async function expectDraft(page) {
  await expect(page.locator("#new-commit-text")).toHaveValue("Finish the outline");
  await expect(page.locator("#new-commit-min")).toHaveValue("15");
  await expect(page.locator("#new-commit-target")).toHaveValue("target-2");
  await expect(page.locator("#new-commit-keep")).toBeChecked();
}

test("usage startup render preserves the draft, focus and selection", async ({ page }) => {
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  await page.route("**/platform-usage.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await ready;
    await route.continue();
  });
  await fillDraft(page, true);
  const input = page.locator("#new-commit-text");
  await input.focus();
  const original = await input.elementHandle();
  const before = await original.evaluate((node) => {
    node.setSelectionRange(2, 6, "backward");
    return window.todayPanelRenderCount;
  });
  release();
  await page.waitForFunction((count) => window.todayPanelRenderCount > count, before);
  expect(await original.evaluate((node) => node.isConnected)).toBe(false);
  await expectDraft(page);
  await expect(input).toBeFocused();
  expect(await input.evaluate((node) => [
    node.selectionStart, node.selectionEnd, node.selectionDirection,
  ])).toEqual([2, 6, "backward"]);
});

test("collapse and reopen preserve the draft and leave focus on the toggle", async ({ page }) => {
  await fillDraft(page);
  const toggle = page.locator("#add-to-plan-toggle");
  await toggle.click();
  await expect(page.locator("#plan-tools-panel")).toHaveAttribute("hidden", "");
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(page.locator("#new-commit-text")).toBeVisible();
  await expectDraft(page);
  await expect(toggle).toBeFocused();
});

test("a successful add restores defaults across later renders", async ({ page }) => {
  await fillDraft(page);
  await page.locator('[data-action="add-commit"]').click();
  await expect(page.locator("#panel-today")).toContainText("Finish the outline");
  const toggle = page.locator("#add-to-plan-toggle");
  await toggle.click();
  await toggle.click();
  await expect(page.locator("#new-commit-text")).toHaveValue("");
  await expect(page.locator("#new-commit-min")).toHaveValue("30");
  await expect(page.locator("#new-commit-target")).toHaveValue("target-1");
  await expect(page.locator("#new-commit-keep")).not.toBeChecked();
});
