import { icon, hydrateIcons } from "./icons.js";
hydrateIcons();
import { SITE_VERSION } from "./version.js";
import {
  checkSoftCapSum,
  metricIsUpward,
  metricProgressPct,
  scaleSoftCapsToFit,
  snapMetricToTarget,
  stepMetricAwayFromTarget,
  stepMetricTowardTarget,
} from "./target.js";
import {
  loadState,
  saveState,
  uid,
  todayISO,
  appendAudit,
  defaultState,
  discardInvalidCommitments,
  exportState,
  importState,
  pruneOldCommitments,
  pruneOldUsageSamples,
} from "./store.js";
import {
  checkPlanAccept,
  replanToday,
  errorLabel,
  dailySoftCapMinutes,
  snapEstimateMin,
} from "./capacity.js";
import {
  CHAPTERS,
  canArmBlocks,
  isReady,
  chapterStatus,
  currentNotificationPermission,
  reconcileNotificationPermission,
  requestNotificationPermission,
} from "./tutorial.js";
import {
  appendUsageSample,
  createSessionTracker,
  presentUsageTotal,
  removeUsageSampleAt,
  summarizeDayByApp,
} from "./usage.js";
import {
  breakGlassPolicy,
  breakGlassRemainingSec,
  breakGlassUsesToday,
  formatFocusRemaining,
  isAppBlocked,
  upsertBlockRule,
  validateBreakGlassComplete,
} from "./block.js";
import {
  explainPlanChange,
  explainReplanChange,
  pickNextCommitment,
  previewAcceptAll,
  proposeDayPlan,
  rankCommitments,
  returnNudge,
} from "./ally.js";
import {
  attentionMismatchNote,
  findSameDayDuplicate,
  formatClockHours,
  formatDayPlanText,
  formatWeekHonestyText,
  intentionStreak,
  nextDayISO,
  pruneAuditEntries,
  stalePendingCommitments,
  weekDayBreakdown,
  weekJourneyStats,
  weekReflection,
} from "./journey.js";



function createWebSessionBackend() {
  return {
    id: "web-session",
    label: "This tab (visibility + focus)",
    available: true,
    capabilities: { session: true, perApp: false, realtime: true },
    async listTodaySamples() {
      return [];
    },
    async requestPermission() {
      return "granted";
    },
    async permissionStatus() {
      return "granted";
    },
  };
}

function defaultUsageBackendHonesty(backend) {
  if (!backend) return "No usage backend selected.";
  if (backend.id === "web-session") {
    return "Tracking this AIly tab only (visible + focused). Other apps are manual samples until OS hooks ship.";
  }
  if (backend.id === "android-usagestats") {
    if (backend.available) {
      return "Android local daily totals — read only after tutorial consent and the system usage-access grant.";
    }
    return "Android UsageStats adapter is scaffolded but not installed — samples stay manual/session-only.";
  }
  if (backend.id === "windows-foreground-session") {
    return "Windows local foreground totals since AIly opened — process names only; no titles, paths, or historical activity.";
  }
  return backend.label || backend.id;
}

let usageBackendHonesty = defaultUsageBackendHonesty;

function paintActivity(element) {
  activityViewModule.renderActivityPanel({
    element,
    audit: state.audit || [],
    activityFilter: state.ui.activityFilter || "",
    onFilter: (value) => {
      state.ui.activityFilter = String(value).trim().slice(0, 80);
      persist();
    },
  });
  element.removeAttribute("aria-busy");
}

function renderActivity() {
  const element = $("#panel-activity");
  if (activityViewModule) {
    paintActivity(element);
    return;
  }
  element.setAttribute("aria-busy", "true");
  element.innerHTML = "<p class='muted'>Loading Activity…</p>";
  activityViewPromise ||= import("./activity-view.js");
  void activityViewPromise
    .then((module) => {
      activityViewModule = module;
      if (state.ui.tab === "activity") paintActivity(element);
    })
    .catch(() => renderDeferredLoadError(element, "Activity"));
}
const WINDOWS_DOWNLOAD_URL = "https://github.com/AlphaeusNg/AIly/releases/latest/download/AIly-setup.exe";
const BACKUP_STALE_MS = 7 * 24 * 60 * 60 * 1000;

async function markDesktopReady() {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (typeof invoke !== "function") return;
  try {
    const acknowledgement = await invoke("desktop_ready");
    if (acknowledgement === "AIly frontend ready") {
      document.title = "AIly — Ready";
    }
  } catch (err) {
    console.warn("AIly desktop readiness check failed", err);
  }
}

let state = loadState();
const initialNotificationReconciliation = reconcileNotificationPermission(
  state,
  currentNotificationPermission(),
);
if (initialNotificationReconciliation.changed) {
  appendAudit(
    state,
    "permission.reconcile",
    `notifications:${initialNotificationReconciliation.permission}`,
  );
}
let usageBackend = createWebSessionBackend();
let usesAndroidUsage = false;
let usesWindowsUsage = false;
let usesNativeUsage = false;
const usageBackendReady = import("./platform-usage.js")
  .then((mod) => {
    usageBackendHonesty = mod.usageBackendHonesty;
    usageBackend = mod.selectUsageBackend();
    usesAndroidUsage = usageBackend.id === "android-usagestats" && usageBackend.available;
    usesWindowsUsage = usageBackend.id === "windows-foreground-session" && usageBackend.available;
    usesNativeUsage = usesAndroidUsage || usesWindowsUsage;
    nativeUsageConsentWasStored = usesNativeUsage && !!state.tutorial.permissions.usage;
    nativeUsageConsentPending = usesAndroidUsage && nativeUsageConsentWasStored;
    platformUsageStatus = usesNativeUsage ? "checking" : "unsupported";
    if (nativeUsageConsentWasStored) {
      // Fail closed until the installed native bridge confirms availability.
      state.tutorial.permissions.usage = false;
    }
    return usageBackend;
  })
  .catch(() => usageBackend);
let nativeUsageConsentWasStored = false;
let nativeUsageConsentPending = false;
{
  const pruned = pruneOldCommitments(state, 45, todayISO());
  const prunedUsage = pruneOldUsageSamples(state, 45, todayISO());
  if (pruned > 0 || prunedUsage > 0) {
    appendAudit(
      state,
      "state.prune",
      `commitments:${pruned} usage:${prunedUsage}`
    );
  }
  if (pruned > 0 || prunedUsage > 0 || initialNotificationReconciliation.changed) {
    saveState(state);
  }
}
/** @type {{ ok: boolean, error?: string, message?: string } | null} */
let lastSave = null;
/** @type {null | { text: string, targetId: string, estimateMin: number, mustKeep: boolean }} */
let pendingIntention = null;
/** @type {null | { ruleId: string, startedAt: number, timer: number | null }} */
let pendingBreakGlass = null;
/** @type {null | { summary: string, proposals: Array }} */
let allyProposal = null;
/**
 * Session-only “Add to plan” disclosure.
 * null follows the plan: collapsed when today is empty, open when it already has commitments.
 */
let planToolsExpanded = null;
let commitmentDraft = null;

function planToolsIsOpen(todayCount) {
  if (planToolsExpanded == null) return todayCount > 0 || !!allyProposal;
  return planToolsExpanded;
}
/** @type {BeforeInstallPromptEvent | null} */
let deferredInstall = null;
/** @type {ServiceWorkerRegistration | null} */
let swRegistration = null;
let updateBannerDismissed = false;
let helpOpen = false;
let moreOpen = false;
let blocksViewModule = null;
let blocksViewPromise = null;
let activityViewModule = null;
let activityViewPromise = null;
let tutorialViewModule = null;
let tutorialViewPromise = null;
let setupViewModule = null;
let setupViewPromise = null;
const MORE_TABS = new Set(["blocks", "setup", "activity"]);
const sessionStartedAt = Date.now();
const usageVisitId = uid();
let skipIntentionThisSession = false;
let usageTracker = null;
let platformUsageSamples = [];
let platformUsageStatus = usesNativeUsage ? "checking" : "unsupported";
let lastPlatformUsageRefreshAt = 0;
let lastHiddenAt = 0;
let lastReturnNudgeAt = 0;
/** @type {null | ReturnType<typeof returnNudge>} */
let activeReturnNudge = null;
/** @type {Array<{ type: string, payload: any }>} */
let undoStack = [];
const MAX_UNDO = 12;

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const MODAL_SELECTOR = '.modal-backdrop[role="dialog"]';
const MODAL_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");
let activeModalElement = null;
let modalReturnFocus = null;
let recentModalTrigger = null;
let modalSyncFrame = 0;

function topVisibleModal() {
  const modals = $$(MODAL_SELECTOR);
  for (let index = modals.length - 1; index >= 0; index -= 1) {
    if (!modals[index].classList.contains("hidden")) return modals[index];
  }
  return null;
}

function focusDescriptor(element) {
  if (!(element instanceof HTMLElement) || element === document.body) return null;
  return {
    element,
    id: element.id || "",
    action: element.dataset.action || "",
    nav: element.dataset.nav || "",
  };
}

function resolveFocusDescriptor(descriptor) {
  if (!descriptor) return null;
  if (descriptor.element?.isConnected) return descriptor.element;
  const escaped = (value) => globalThis.CSS?.escape?.(value) || value.replace(/["\\]/g, "\\$&");
  if (descriptor.id) return document.getElementById(descriptor.id);
  if (descriptor.action) return $(`[data-action="${escaped(descriptor.action)}"]`);
  if (descriptor.nav) return $(`.side [data-nav="${escaped(descriptor.nav)}"]`);
  return null;
}

function modalFocusableElements(modal) {
  return $$(MODAL_FOCUSABLE_SELECTOR, modal).filter(
    (element) => !element.hidden && !element.closest("[inert]") && element.getClientRects().length > 0,
  );
}

function syncModalAccessibility() {
  modalSyncFrame = 0;
  const modal = topVisibleModal();
  const shell = $("#app-shell");

  for (const candidate of $$(MODAL_SELECTOR)) {
    if (candidate !== modal && !candidate.classList.contains("hidden")) {
      candidate.setAttribute("inert", "");
    } else {
      candidate.removeAttribute("inert");
    }
  }

  if (modal) {
    shell?.setAttribute("inert", "");
    if (modal !== activeModalElement) {
      if (!activeModalElement) {
        const current = focusDescriptor(document.activeElement);
        const recent = recentModalTrigger && performance.now() - recentModalTrigger.at < 1500
          ? recentModalTrigger.descriptor
          : null;
        modalReturnFocus = current || recent;
      }
      activeModalElement = modal;
      const initial = modal.querySelector("[data-modal-initial]");
      const focusTarget =
        (initial instanceof HTMLElement && !initial.matches(":disabled") ? initial : null) ||
        modalFocusableElements(modal)[0];
      if (!modal.contains(document.activeElement)) focusTarget?.focus();
    }
    return;
  }

  shell?.removeAttribute("inert");
  if (!activeModalElement) return;
  activeModalElement = null;
  const returnTarget = resolveFocusDescriptor(modalReturnFocus);
  modalReturnFocus = null;
  recentModalTrigger = null;
  returnTarget?.focus();
}

function scheduleModalAccessibilitySync() {
  if (modalSyncFrame) return;
  modalSyncFrame = requestAnimationFrame(syncModalAccessibility);
}

function handleModalKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return;
  const modal = topVisibleModal();
  if (!modal) return;
  if (event.key === "Escape") {
    const close = modal.querySelector("[data-modal-close]");
    if (!close) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close.click();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = modalFocusableElements(modal);
  if (!focusable.length) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!modal.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener("keydown", handleModalKeydown, true);

function persist({ failureMessage = "" } = {}) {
  moreOpen = false;
  lastSave = saveState(state);
  render();
  if (lastSave && !lastSave.ok) {
    showToast(
      failureMessage || `Could not save locally (${lastSave.error || "error"}). Your latest change may be lost on refresh.`,
      "error",
      6000
    );
  }
  updateSaveStatus();
  return lastSave;
}

function persistWithOutcome(successMessage, failureMessage, ms = 3200) {
  const result = persist({ failureMessage });
  if (result?.ok) showToast(successMessage, "ok", ms);
  return result;
}

function updateSaveStatus() {
  const el = $("#save-status");
  if (!el) return;
  if (!lastSave) {
    el.hidden = true;
    return;
  }
  if (lastSave.ok) {
    el.hidden = true;
    el.textContent = "";
    el.className = "save-status is-ok";
    return;
  }
  el.hidden = false;
  el.className = "save-status is-error";
  el.textContent = "Save failed — storage full or blocked";
}

function reconcileLiveNotificationPermission({ announce = false } = {}) {
  const result = reconcileNotificationPermission(state, currentNotificationPermission());
  if (!result.changed) return result;
  appendAudit(state, "permission.reconcile", `notifications:${result.permission}`);
  persist();
  if (announce) {
    showToast(
      "Browser notifications are no longer allowed. AIly turned them off; in-app nudges still work.",
      "ok",
      5000,
    );
  }
  return result;
}

function pushUndo(entry) {
  undoStack.unshift(entry);
  undoStack = undoStack.slice(0, MAX_UNDO);
}

function undoLast() {
  const entry = undoStack.shift();
  if (!entry) {
    showToast("Nothing to undo.", "ok");
    return;
  }
  if (entry.type === "drop-commit") {
    const c = state.commitments.find((x) => x.id === entry.payload.id);
    if (c) {
      c.status = entry.payload.prevStatus || "pending";
      appendAudit(state, "undo.drop", c.text);
      persist();
      showToast("Restored dropped commitment.", "ok");
      return;
    }
  }
  if (entry.type === "hide-done") {
    for (const item of entry.payload || []) {
      const c = state.commitments.find((x) => x.id === item.id);
      if (c) c.status = item.prevStatus || "done";
    }
    appendAudit(state, "undo.hide_done", `${(entry.payload || []).length}`);
    persist();
    showToast("Restored completed items on Today.", "ok");
    return;
  }
  if (entry.type === "defer-tomorrow") {
    for (const item of entry.payload || []) {
      const c = state.commitments.find((x) => x.id === item.id);
      if (c && item.prevDate) c.planDate = item.prevDate;
    }
    appendAudit(state, "undo.defer_tomorrow", `${(entry.payload || []).length}`);
    persist();
    showToast("Restored previous plan dates.", "ok");
    return;
  }
  if (entry.type === "replan") {
    for (const item of entry.payload || []) {
      const c = state.commitments.find((x) => x.id === item.id);
      if (!c) continue;
      if (item.prevStatus) c.status = item.prevStatus;
      if (Number.isFinite(item.prevEstimate)) c.estimateMin = item.prevEstimate;
    }
    appendAudit(state, "undo.replan", `${(entry.payload || []).length}`);
    persist();
    showToast("Undid replan drops/shrinks.", "ok");
    return;
  }
  if (entry.type === "ally-accept") {
    let restored = 0;
    for (const item of entry.payload || []) {
      const commitment = state.commitments.find((candidate) => candidate.id === item.id);
      if (!commitment) continue;
      commitment.status = "dropped";
      restored += 1;
    }
    appendAudit(state, "undo.plan", `${restored}`);
    persist();
    showToast("Undid the accepted plan change. Consent is unchanged.", "ok");
    return;
  }
  showToast("Could not undo that action.", "error");
}

function showToast(message, kind = "ok", ms = 3200) {
  const host = $("#toast-host");
  if (!host) return;
  // Cap concurrent toasts so spam actions don't flood the screen.
  while (host.children.length >= 3) {
    host.firstElementChild?.remove();
  }
  const el = document.createElement("div");
  el.className = `toast is-${kind}`;
  el.textContent = message;
  host.appendChild(el);
  window.setTimeout(() => {
    el.classList.add("is-leaving");
    window.setTimeout(() => el.remove(), 280);
  }, ms);
}

function softCaps() {
  const active = state.targets.filter((t) => t.status === "active");
  return active
    .filter((t) => t.softCapacityHours != null)
    .map((t) => ({ targetId: t.id, hours: t.softCapacityHours }));
}

/** Soft-cap hours still free this week for a target (today + rough week view). */
function softCapRemainingHours(targetId) {
  const soft = softCaps().find((s) => s.targetId === targetId);
  if (!soft) return null;
  const usedMin = (state.commitments || [])
    .filter((c) => c.targetId === targetId && c.status !== "dropped")
    .reduce((a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0), 0);
  return Math.max(0, soft.hours - usedMin / 60);
}

function softCapOverTargets() {
  return softCaps()
    .map((s) => {
      const rem = softCapRemainingHours(s.targetId);
      const t = state.targets.find((x) => x.id === s.targetId);
      return { targetId: s.targetId, title: t?.title || s.targetId, remaining: rem, hours: s.hours };
    })
    .filter((x) => x.remaining != null && x.remaining <= 0);
}

/** Pending minutes on today for a target. */
function todayPendingMinForTarget(targetId) {
  return todayCommitments()
    .filter((c) => c.targetId === targetId && c.status === "pending")
    .reduce((a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0), 0);
}

function todayCommitments() {
  const d = todayISO();
  return state.commitments.filter((c) => c.planDate === d && c.status !== "dropped");
}

function usageReading() {
  return presentUsageTotal({
    backend: usageBackend,
    permission: state.tutorial.permissions.usage ? "granted" : "denied",
    status: usesNativeUsage ? platformUsageStatus : "granted",
    platformSamples: platformUsageSamples,
    manualSamples: state.usageSamples || [],
    day: todayISO(),
    visitId: usageVisitId,
  });
}

function usageHonestyFields(reading) {
  return {
    todayUsageMin: reading.measured ? reading.minutes : 0,
    usageMeasured: reading.measured,
    usageWindow: reading.windowLabel,
  };
}

function allUsageSamples() {
  return [...platformUsageSamples, ...(state.usageSamples || [])];
}

function flushUsageSample(entry) {
  if (!state.tutorial.permissions.usage) return;
  const result = appendUsageSample(state.usageSamples || [], {
    ...entry,
    source: entry.source || "web-session",
    visitId: usageVisitId,
  });
  if (!result.added) return;
  state.usageSamples = result.samples;
  appendAudit(
    state,
    result.merged ? "usage.merge" : "usage.session",
    `${entry.app} +${entry.mins}m`
  );
  // Quiet persist without full toast noise — still re-render if on Usage.
  lastSave = saveState(state);
  if (state.ui.tab === "usage" || state.ui.tab === "today") render();
  updateSaveStatus();
}

function syncUsageTracker() {
  const granted = !!state.tutorial.permissions.usage && usageBackend.capabilities.session;
  if (granted && !usageTracker) {
    usageTracker = createSessionTracker({
      appName: "AIly",
      minFlushMinutes: 1,
      onFlush: flushUsageSample,
    });
    usageTracker.start();
  } else if (!granted && usageTracker) {
    usageTracker.stop();
    usageTracker = null;
  }
}

function commitUsageGrant(chapterId = "attention", options = {}) {
  const changed = !state.tutorial.permissions.usage;
  state.tutorial.permissions.usage = true;
  nativeUsageConsentPending = false;
  nativeUsageConsentWasStored = false;
  if (chapterStatus(state, chapterId) !== "done") completeChapter(chapterId);
  if (!options.restoring && changed) {
    const source = usesAndroidUsage
      ? "usage:android"
      : usesWindowsUsage
        ? "usage:windows-session"
        : "usage";
    appendAudit(state, "permission.grant", source);
    persist();
  } else if (options.restoring) {
    render();
  }
  syncUsageTracker();
}

async function requestUsageGrant(chapterId = "attention") {
  try {
    await usageBackendReady;
    const result = await usageBackend.requestPermission();
    if (result === "granted") {
      commitUsageGrant(chapterId);
      await refreshPlatformUsage({ force: true });
      showToast(
        usesAndroidUsage
          ? "Android usage access confirmed — local daily totals are on."
          : usesWindowsUsage
            ? "Windows foreground tracking on — local session totals are on."
          : "Usage tracking on — AIly will log this tab’s attention.",
        "ok",
        4500,
      );
      return true;
    }
    if (result === "settings_opened") {
      nativeUsageConsentPending = true;
      nativeUsageConsentWasStored = false;
      platformUsageStatus = "waiting";
      render();
      showToast("Choose AIly in Android Usage Access, then return here.", "ok", 5500);
      return false;
    }
    showToast("Usage access is unavailable on this installation.", "error", 4500);
  } catch {
    showToast("Could not request usage access. You can try again safely.", "error", 4500);
  }
  return false;
}

async function refreshPlatformUsage(options = {}) {
  await usageBackendReady;
  if (!usesNativeUsage) return;
  const now = Date.now();
  if (!options.force && now - lastPlatformUsageRefreshAt < 60_000) return;
  lastPlatformUsageRefreshAt = now;
  const pending = nativeUsageConsentPending;
  try {
    const permission = await usageBackend.permissionStatus();
    platformUsageStatus = permission;
    if (permission !== "granted") {
      platformUsageSamples = [];
      nativeUsageConsentPending = false;
      if (state.tutorial.permissions.usage || nativeUsageConsentWasStored) {
        state.tutorial.permissions.usage = false;
        nativeUsageConsentWasStored = false;
        appendAudit(state, "permission.revoke", `usage:${usageBackend.id}`);
        persist();
        syncUsageTracker();
      } else if (state.ui.tab === "usage") {
        renderUsage();
      }
      if (usesAndroidUsage && options.fromSettings && pending) {
        showToast("Android usage access was not granted. AIly left tracking off.", "ok", 5000);
      }
      return;
    }

    let grantedThisPass = false;
    if (nativeUsageConsentWasStored) {
      commitUsageGrant("attention", { restoring: true });
      grantedThisPass = true;
    } else if (usesAndroidUsage && pending) {
      commitUsageGrant("attention");
      grantedThisPass = true;
      showToast("Android usage access confirmed — local daily totals are on.", "ok", 4500);
    }
    if (state.tutorial.permissions.usage) {
      platformUsageSamples = await usageBackend.listTodaySamples({ consented: true });
    } else {
      platformUsageSamples = [];
    }
    if (state.ui.tab === "usage") {
      // Grant/revoke chrome changes need a full mount; sample refresh keeps the form.
      if (grantedThisPass) renderUsage();
      else paintUsageTotals();
    }
    if (state.ui.tab === "today") renderToday();
  } catch {
    platformUsageStatus = "error";
    platformUsageSamples = [];
    if (options.force || options.fromSettings) {
      showToast(
        `${usesWindowsUsage ? "Windows session" : "Android usage"} totals could not be read. No data left the device.`,
        "error",
        5000,
      );
    }
    if (state.ui.tab === "usage") renderUsage();
  }
}

function startBreakGlass(ruleId) {
  const rule = state.blockRules.find((r) => r.id === ruleId);
  if (!rule?.armed) return;
  if (pendingBreakGlass?.timer) window.clearInterval(pendingBreakGlass.timer);
  pendingBreakGlass = {
    ruleId,
    startedAt: Date.now(),
    timer: window.setInterval(() => {
      renderBreakGlassModal();
    }, 250),
  };
  renderBreakGlassModal();
}

function cancelBreakGlass() {
  if (pendingBreakGlass?.timer) window.clearInterval(pendingBreakGlass.timer);
  pendingBreakGlass = null;
  renderBreakGlassModal();
}

function completeBreakGlass() {
  if (!pendingBreakGlass) return;
  const rule = state.blockRules.find((r) => r.id === pendingBreakGlass.ruleId);
  if (!rule) {
    cancelBreakGlass();
    return;
  }
  const policy = breakGlassPolicy(rule);
  const reason = $("#breakglass-reason")?.value || "";
  const check = validateBreakGlassComplete({
    startedAtMs: pendingBreakGlass.startedAt,
    delaySec: policy.delaySec,
    requireReason: policy.requireReason,
    reason,
    usesToday: breakGlassUsesToday(state.audit || [], todayISO()),
    dailyLimit: policy.dailyLimit,
  });
  if (!check.ok) {
    showToast(check.error, "error");
    return;
  }
  rule.armed = false;
  appendAudit(state, "block.break_glass", `${rule.appKeys.join(",")}: ${reason.trim()}`);
  cancelBreakGlass();
  persist();
  showToast("Unlocked. Your journey stays honest — reason logged.", "ok", 4000);
}

function renderBreakGlassModal() {
  const modal = $("#breakglass-modal");
  if (!modal) return;
  const show = !!pendingBreakGlass;
  modal.classList.toggle("hidden", !show);
  scheduleModalAccessibilitySync();
  if (!show || !pendingBreakGlass) return;
  const rule = state.blockRules.find((r) => r.id === pendingBreakGlass.ruleId);
  if (!rule) {
    cancelBreakGlass();
    return;
  }
  const policy = breakGlassPolicy(rule);
  const left = breakGlassRemainingSec(pendingBreakGlass.startedAt, policy.delaySec);
  const ready = left === 0;
  $("#breakglass-body").textContent = `You set ${rule.appKeys.join(", ")} off-limits (${rule.mode}). Wait the delay, then unlock with a reason.`;
  const cd = $("#breakglass-countdown");
  if (cd) {
    cd.textContent = ready ? "Ready" : `${left}s`;
    cd.classList.toggle("is-ready", ready);
  }
  const btn = $("#breakglass-confirm");
  if (btn) btn.disabled = !ready;
}

function plannedMinutes() {
  return todayCommitments().reduce((a, c) => a + c.estimateMin, 0);
}

function sessionMinutes() {
  return Math.max(0, Math.round((Date.now() - sessionStartedAt) / 60000));
}

function allyTimeMessage(dailyCap, planned, reading) {
  const session = sessionMinutes();
  const parts = [];
  parts.push(
    `You've planned <strong>${formatClockHours(planned)}</strong> of a <strong>${formatClockHours(dailyCap)}</strong> day.`
  );
  if (reading?.measured && reading.minutes > 0) {
    parts.push(
      `Measured <strong>${reading.minutes | 0}m</strong> · ${escapeHtml(reading.windowLabel)}.`
    );
  } else if (reading && !reading.measured && reading.manualMinutes > 0) {
    parts.push(
      `Saved notes <strong>${reading.manualMinutes | 0}m</strong> · not measured usage.`
    );
  }
  parts.push(
    `<span id="today-session-line"${session < 1 ? " hidden" : ""}>This AIly session: <strong id="today-session-mins">${session}m</strong>.</span>`
  );
  parts.push("Pause a second — is this how you want to spend the next stretch?");
  return parts.join(" ");
}

function meterClass(ratio) {
  if (ratio > 1) return "is-over";
  if (ratio >= 0.85) return "is-warn";
  return "";
}

function dismissBootSplash() {
  const splash = $("#boot-splash");
  const shell = $("#app-shell");
  if (shell) {
    shell.hidden = false;
  }
  document.body.classList.remove("is-booting");
  document.body.classList.add("app-ready");
  if (!splash) return;
  // Short brand beat — intentional without stalling Today.
  // Reduce-motion and already-ready sessions skip the artificial wait.
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const minMs = reduceMotion ? 0 : 300;
  const started = performance.now();
  const finish = () => {
    const wait = Math.max(0, minMs - (performance.now() - started));
    window.setTimeout(() => {
      splash.classList.add("is-done");
      window.setTimeout(() => splash.remove(), 500);
    }, wait);
  };
  // Wait a frame so first paint of the app shell lands under the splash.
  requestAnimationFrame(() => requestAnimationFrame(finish));
}

function applyUiPrefs() {
  document.body.classList.toggle("density-compact", state.ui.density === "compact");
  document.body.classList.toggle("reduce-motion", !!state.ui.reduceMotion);
  document.body.classList.toggle("high-contrast", !!state.ui.highContrast);
}

function renderDeferredLoadError(element, label) {
  element.removeAttribute("aria-busy");
  element.innerHTML = `<div class="banner warn">${label} could not load from this local shell.
    <button type="button" data-action="apply-update">Reload AIly</button></div>`;
}

/** Tabs whose panel DOM has been built at least once this session. */
const renderedTabs = new Set();

function renderChrome() {
  applyUiPrefs();
  const brand = $("#brand-version");
  if (brand) brand.textContent = SITE_VERSION.id;
  const tray = $("#tray-status");
  if (tray) tray.textContent = trayLabel();
  renderNetStatus();
  renderInstallBanner();
  renderNav();
}

function renderActivePanel(tab = state.ui.tab) {
  $$(".panel").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== tab));
  // Cold boot and later persist passes only build the visible tab.
  if (tab === "today") renderToday();
  else if (tab === "targets") renderTargets();
  else if (tab === "review") renderReview();
  else if (tab === "usage") renderUsage();
  else if (tab === "blocks") renderBlocks();
  else if (tab === "setup") renderSetup();
  else if (tab === "activity") renderActivity();
  renderedTabs.add(tab);
  document.body.dataset.activePanel = tab;
  document.body.dataset.renderedTabs = [...renderedTabs].join(",");
}

function renderOpenModals() {
  // Closed sheets stay untouched so first paint does not build their bodies.
  if (state.ui.tutorialOpen) renderTutorialModal();
  else {
    const tutorial = $("#tutorial-modal");
    if (tutorial && !tutorial.classList.contains("hidden")) tutorial.classList.add("hidden");
  }
  if (pendingIntention) renderIntentionModal();
  else {
    const intention = $("#intention-modal");
    if (intention && !intention.classList.contains("hidden")) intention.classList.add("hidden");
  }
  if (pendingBreakGlass) renderBreakGlassModal();
  else {
    const glass = $("#breakglass-modal");
    if (glass && !glass.classList.contains("hidden")) glass.classList.add("hidden");
  }
  if (state.ui.checkInOpen) renderCheckInModal();
  else {
    const checkin = $("#checkin-modal");
    if (checkin && !checkin.classList.contains("hidden")) checkin.classList.add("hidden");
  }
  if (activeReturnNudge) renderReturnNudgeModal();
  else {
    const nudge = $("#return-nudge-modal");
    if (nudge && !nudge.classList.contains("hidden")) nudge.classList.add("hidden");
  }
  if (helpOpen) renderHelpModal();
  else {
    const help = $("#help-modal");
    if (help && !help.classList.contains("hidden")) help.classList.add("hidden");
  }
  if (moreOpen) renderMoreSheet();
  else {
    const more = $("#more-sheet");
    if (more && !more.classList.contains("hidden")) more.classList.add("hidden");
    const trigger = $("[data-action='open-more']");
    if (trigger) trigger.setAttribute("aria-expanded", "false");
  }
  scheduleModalAccessibilitySync();
}

function render() {
  renderChrome();
  renderActivePanel(state.ui.tab || "today");
  renderOpenModals();
  syncUsageTracker();
  maybeOfferCheckIn();
  updateSaveStatus();
}

function renderHelpModal() {
  const modal = $("#help-modal");
  if (!modal) return;
  modal.classList.toggle("hidden", !helpOpen);
  scheduleModalAccessibilitySync();
}

function renderMoreSheet() {
  const modal = $("#more-sheet");
  if (!modal) return;
  modal.classList.toggle("hidden", !moreOpen);
  scheduleModalAccessibilitySync();
  const trigger = $("[data-action='open-more']");
  if (trigger) trigger.setAttribute("aria-expanded", moreOpen ? "true" : "false");
}

function closeMoreSheet() {
  if (!moreOpen) return;
  moreOpen = false;
  renderMoreSheet();
}

function maybeOfferCheckIn() {
  if (!isReady(state)) return;
  if (state.ui.tutorialOpen) return;
  if (state.ui.checkInOpen) return;
  const day = todayISO();
  if (state.ui.lastCheckInDate === day) return;
  // Defer a beat so boot splash / first paint settle.
  if (maybeOfferCheckIn._scheduled) return;
  maybeOfferCheckIn._scheduled = true;
  window.setTimeout(() => {
    maybeOfferCheckIn._scheduled = false;
    if (!isReady(state) || state.ui.tutorialOpen) return;
    if (state.ui.lastCheckInDate === todayISO()) return;
    state.ui.checkInOpen = true;
    renderCheckInModal();
  }, 700);
}

function renderCheckInModal() {
  const modal = $("#checkin-modal");
  if (!modal) return;
  const show = !!state.ui.checkInOpen;
  modal.classList.toggle("hidden", !show);
  scheduleModalAccessibilitySync();
  if (!show) return;
  const input = $("#checkin-intention");
  if (input && !input.value && state.ui.dailyIntention) {
    input.value = state.ui.dailyIntention;
  }
  const note = $("#checkin-note");
  if (note && !note.value && state.ui.dailyNote) {
    note.value = state.ui.dailyNote;
  }
}

function saveCheckIn() {
  const text = ($("#checkin-intention")?.value || "").trim().slice(0, 280);
  const note = ($("#checkin-note")?.value || "").trim().slice(0, 500);
  const focusMin = Number($("#checkin-focus-min")?.value) || 0;
  state.ui.dailyIntention = text;
  state.ui.dailyNote = note;
  state.ui.lastCheckInDate = todayISO();
  state.ui.checkInOpen = false;
  if (focusMin > 0) {
    state.ui.focusSessionEndsAt = Date.now() + focusMin * 60_000;
    // Soft-arm all idle rules the user already created (still requires canArmBlocks).
    let armed = 0;
    if (canArmBlocks(state)) {
      for (const r of state.blockRules || []) {
        if (!r.armed && (r.appKeys || []).length) {
          r.armed = true;
          armed += 1;
          appendAudit(state, "block.arm_focus", r.appKeys.join(","));
        }
      }
    }
    appendAudit(state, "focus.start", `${focusMin}m`);
    if (focusMin > 0 && !canArmBlocks(state)) {
      showToast("Focus timer started. Complete usage + admin grants to auto-arm blocks.", "ok", 4500);
    } else if (armed) {
      showToast(`Intention set · focus ${focusMin}m · armed ${armed} rule${armed === 1 ? "" : "s"}.`, "ok", 4500);
      persist();
      return;
    }
  }
  appendAudit(state, "checkin.save", text || "(empty)");
  persist();
  showToast(
    text
      ? `Intention set${focusMin ? ` · focus ${focusMin}m` : ""}.`
      : "Check-in noted. You can set an intention anytime from Today.",
    "ok",
    4000
  );
}

function skipCheckIn() {
  state.ui.lastCheckInDate = todayISO();
  state.ui.checkInOpen = false;
  appendAudit(state, "checkin.skip", todayISO());
  persist();
}

function focusRemainingMin() {
  if (state.ui.focusPausedRemainingMs > 0) {
    return Math.ceil(state.ui.focusPausedRemainingMs / 60000);
  }
  const ends = state.ui.focusSessionEndsAt || 0;
  if (!ends || ends <= Date.now()) return 0;
  return Math.ceil((ends - Date.now()) / 60000);
}

function focusRemainingLabel() {
  if (state.ui.focusPausedRemainingMs > 0) {
    const totalSec = Math.ceil(state.ui.focusPausedRemainingMs / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    if (m >= 5) return `${m}m (paused)`;
    return `${m}:${String(s).padStart(2, "0")} (paused)`;
  }
  return formatFocusRemaining(state.ui.focusSessionEndsAt || 0) || "";
}

function isFocusPaused() {
  return (state.ui.focusPausedRemainingMs || 0) > 0;
}


let focusActionsPromise;
let focusActionGeneration = 0;
function ensureFocusActions() {
  if (!focusActionsPromise) {
    focusActionsPromise = import("./focus-actions.js").then(({ createFocusActions }) =>
      createFocusActions({ getState: () => state, canArmBlocks, appendAudit, persist, showToast })
    ).catch((error) => { focusActionsPromise = null; throw error; });
  }
  return focusActionsPromise;
}
async function runFocusAction(name, ...args) {
  const generation = ++focusActionGeneration;
  const requestedState = state;
  try {
    const actions = await ensureFocusActions();
    if (generation !== focusActionGeneration || state !== requestedState) return;
    actions[name](...args);
  } catch {
    if (generation === focusActionGeneration) showToast("Could not load focus controls. Try again.", "error");
  }
}
function startFocusMinutes(mins, options) { return runFocusAction("startFocusMinutes", mins, options); }
function pauseFocusSession() { return runFocusAction("pauseFocusSession"); }
function resumeFocusSession() { return runFocusAction("resumeFocusSession"); }

function endFocusSessionIfNeeded() {
  if (isFocusPaused()) return false;
  if (!state.ui.focusSessionEndsAt) return false;
  if (state.ui.focusSessionEndsAt > Date.now()) return false;
  state.ui.focusSessionEndsAt = 0;
  state.ui.focusPausedRemainingMs = 0;
  // Soft policy: disarm rules when the timed focus session ends.
  let disarmed = 0;
  for (const r of state.blockRules || []) {
    if (r.armed) {
      r.armed = false;
      disarmed += 1;
    }
  }
  appendAudit(state, "focus.end", disarmed ? `timer+disarm:${disarmed}` : "timer");
  return true;
}


function isMorningLocal() {
  const h = new Date().getHours();
  return h >= 5 && h < 11;
}

function trayLabel() {
  if (!isReady(state)) return "AIly · Setup";
  const focusLabel = focusRemainingLabel();
  if (focusLabel) {
    const titleBit = focusLabel;
    document.title = `Focus ${titleBit} · AIly`;
    return `AIly · Focus ${focusLabel}`;
  }
  if (document.title.startsWith("Focus ")) {
    document.title = "AIly — Your AI Ally";
  }
  if (state.blockRules.some((r) => r.armed)) return "AIly · Focus";
  if (!navigator.onLine) return "AIly · Offline";
  const pending = pendingReviewCount();
  if (isEveningLocal() && pending > 0) return `AIly · Review ${pending}`;
  if (isMorningLocal() && isReady(state) && state.ui.lastCheckInDate !== todayISO()) {
    return "AIly · Intention?";
  }
  if (pending > 0) return `AIly · ${pending} open`;
  return "AIly · Ready";
}

function renderNetStatus() {
  const el = $("#net-status");
  if (!el) return;
  const online = navigator.onLine;
  el.textContent = online ? "Online" : "Offline";
  el.classList.toggle("is-offline", !online);
  el.title = online
    ? "Network available (data stays local)"
    : "Offline — cached shell; your data is still local";
}

function isTauriShell() {
  return !!(
    typeof window !== "undefined" &&
    (window.__TAURI_INTERNALS__ || window.__TAURI__)
  );
}

function isStandaloneApp() {
  return (
    isTauriShell() ||
    window.matchMedia("(display-mode: standalone)").matches ||
    // @ts-expect-error iOS Safari
    window.navigator.standalone === true
  );
}

function backupIsStale() {
  const raw = state.ui.lastExportAt;
  if (!raw) return true;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t > BACKUP_STALE_MS;
}

function acceptAllPreviewFromState(proposals) {
  return previewAcceptAll({
    proposals: proposals || [],
    existingToday: todayCommitments(),
    allCommitments: state.commitments || [],
    targets: state.targets || [],
    weeklyCapacityHours: state.user.weeklyCapacityHours,
    nightsPerWeek: state.user.nightsPerWeek,
    softCaps: softCaps(),
    planDate: todayISO(),
  });
}

function skipReasonLabel(reason) {
  if (reason === "duplicate") return "already on today";
  if (reason === "inactive") return "target inactive";
  if (reason === "daily_over") return "would overflow today’s soft cap";
  if (reason === "global_over") return "would overflow the week";
  if (reason === "goal_soft_over") return "would overflow a target soft cap";
  if (reason === "soft_sum_over") return "soft caps exceed the week";
  if (reason === "invalid_input") return "invalid estimate";
  return reason || "skipped";
}

function renderInstallBanner() {
  const banner = $("#install-banner");
  if (!banner) return;
  const standalone = isStandaloneApp();
  const dismissed = !!state.ui.installBannerDismissed;
  const show = !standalone && !dismissed;
  banner.classList.toggle("hidden", !show);
  const pwaBtn = $("#install-pwa-btn");
  if (pwaBtn) {
    pwaBtn.disabled = !deferredInstall;
    pwaBtn.title = deferredInstall
      ? "Install the browser PWA — no OS admin, no app blocks"
      : "This browser has not offered a PWA install prompt yet";
  }
  for (const win of $$("[data-windows-package]")) win.href = WINDOWS_DOWNLOAD_URL;
  const update = $("#update-banner");
  if (update) {
    const waiting = !!(swRegistration && swRegistration.waiting && !updateBannerDismissed);
    update.classList.toggle("hidden", !waiting);
  }
}

function watchServiceWorkerUpdates() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.getRegistration().then((reg) => {
    if (!reg) return;
    swRegistration = reg;
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          swRegistration = reg;
          updateBannerDismissed = false;
          renderInstallBanner();
          showToast("Update ready — reload when you can.", "ok", 4000);
        }
      });
    });
    if (reg.waiting && navigator.serviceWorker.controller) {
      renderInstallBanner();
    }
    // Periodic check while the app is open
    window.setInterval(() => {
      reg.update().catch(() => {});
    }, 30 * 60_000);
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // New SW took over after skipWaiting — soft reload if we asked for it.
    if (watchServiceWorkerUpdates._reloading) {
      window.location.reload();
    }
  });
}

function setNavCount(btn, n, show) {
  let pill = btn.querySelector(".nav-count");
  if (show && n > 0) {
    if (!pill) {
      pill = document.createElement("span");
      pill.className = "nav-count";
      btn.appendChild(pill);
    }
    pill.textContent = String(n);
    pill.hidden = false;
  } else if (pill) {
    pill.hidden = true;
  }
}

function renderNav() {
  $$("[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === state.ui.tab);
    if (btn.dataset.nav === "review") {
      setNavCount(btn, pendingReviewCount(), isEveningLocal());
    }
    if (btn.dataset.nav === "today") {
      const n = todayCommitments().filter((c) => c.status === "pending").length;
      setNavCount(btn, n, n > 0 && isReady(state));
    }
    if (btn.dataset.nav === "blocks") {
      const n = (state.blockRules || []).filter((r) => r.armed).length;
      setNavCount(btn, n, n > 0);
    }
    if (btn.dataset.nav === "targets") {
      const n = (state.targets || []).filter((t) => t.status === "active").length;
      setNavCount(btn, n, n > 0 && isReady(state));
    }
  });
  $$(".setup-badge").forEach((badge) => badge.classList.toggle("hidden", isReady(state)));
  const moreBtn = $("[data-action='open-more']");
  if (moreBtn) {
    moreBtn.classList.toggle("active", MORE_TABS.has(state.ui.tab));
    const armed = (state.blockRules || []).filter((r) => r.armed).length;
    setNavCount(moreBtn, armed, armed > 0);
  }
}

function seedDemoJourney(opts = {}) {
  const keepName = !!opts.keepName;
  const priorName = state.user?.displayName || "";
  usageTracker?.stop();
  usageTracker = null;
  if (pendingBreakGlass?.timer) window.clearInterval(pendingBreakGlass.timer);
  pendingBreakGlass = null;
  pendingIntention = null;
  allyProposal = null;
  undoStack = [];
  const t1 = uid();
  const t2 = uid();
  state = defaultState();
  state.user.displayName = keepName && priorName ? priorName : priorName || "Friend";
  state.user.weeklyCapacityHours = 12;
  state.user.nightsPerWeek = 5;
  state.ui.focusPausedRemainingMs = 0;
  state.ui.focusSessionEndsAt = 0;
  state.tutorial.chapters = Object.fromEntries(
    CHAPTERS.map((c) => [c.id, c.required ? "done" : "skipped"])
  );
  state.tutorial.permissions = { usage: true, notifications: false, blockAdmin: true };
  state.ui.tutorialOpen = false;
  state.ui.lastCheckInDate = todayISO();
  state.ui.dailyIntention = "Protect deep work before noon";
  state.targets = [
    {
      id: t1,
      title: "Ship side project",
      status: "active",
      softCapacityHours: 7,
      metrics: [
        {
          name: "shippable pieces",
          unit: "items",
          baseline: 0,
          target: 8,
          current: 2,
          minMeaningfulDelta: 0.4,
        },
      ],
    },
    {
      id: t2,
      title: "Health & rest",
      status: "active",
      softCapacityHours: 5,
      metrics: [
        {
          name: "sessions",
          unit: "n",
          baseline: 0,
          target: 5,
          current: 1,
          minMeaningfulDelta: 0.25,
        },
      ],
    },
  ];
  state.commitments = [
    {
      id: uid(),
      targetId: t1,
      planDate: todayISO(),
      text: "Deep work on hard part",
      estimateMin: 50,
      mustKeep: true,
      priority: 0,
      status: "pending",
    },
    {
      id: uid(),
      targetId: t2,
      planDate: todayISO(),
      text: "Move body / break",
      estimateMin: 15,
      mustKeep: false,
      priority: 2,
      status: "pending",
    },
  ];
  state.blockRules = [
    {
      id: uid(),
      appKeys: ["youtube"],
      mode: "soft_delay",
      armed: false,
      breakGlass: { delaySec: 20, requireReason: true, dailyLimit: 5 },
    },
  ];
  state.usageSamples = [
    { app: "AIly", mins: 12, ts: new Date().toISOString() },
  ];
  appendAudit(state, "demo.seed", "sample journey");
  persist();
  syncUsageTracker();
  showToast("Sample journey loaded. Explore Today, propose, and blocks.", "ok", 4500);
}

function emptyTodayCta() {
  const hasTargets = state.targets.some((t) => t.status === "active");
  if (!hasTargets) {
    return `<div class="empty-hero">
      <img src="assets/logo.svg" width="56" height="56" alt="" />
      <h2>No plan yet</h2>
      <p class="muted">Create a target first — then AIly can help you protect time for it.</p>
      <button type="button" class="primary" data-action="goto-targets">Create a target</button>
    </div>`;
  }
  return `<li class='muted'>No commitments yet — add one above, clone yesterday, or ask AIly to propose.</li>`;
}

function renderToday() {
  const el = $("#panel-today");
  const cap = state.user.weeklyCapacityHours;
  const daily = dailySoftCapMinutes(cap, state.user.nightsPerWeek);
  const today = todayCommitments();
  const hasActiveTargets = state.targets.some((t) => t.status === "active");
  const leadClass = hasActiveTargets ? "primary" : "";
  const planOpen = planToolsIsOpen(today.length);
  const nextThing = pickNextCommitment(today);
  const invalidCommitments = state.recovery?.invalidCommitments || [];
  const used = plannedMinutes();
  const reading = usageReading();
  const ratio = daily > 0 ? used / daily : 0;
  const fillPct = Math.min(100, Math.round(ratio * 100));
  const check = checkPlanAccept({
    weeklyCapacityHours: cap,
    nightsPerWeek: state.user.nightsPerWeek,
    softCaps: softCaps(),
    weekOther: [],
    today: today.map((c) => ({
      id: c.id,
      targetId: c.targetId,
      estimateMin: c.estimateMin,
      mustKeep: c.mustKeep,
    })),
  });

  // Values survive an absent form, but focus belongs only to this render.
  const text = $("#new-commit-text");
  const minutes = $("#new-commit-min");
  const target = $("#new-commit-target");
  const keep = $("#new-commit-keep");
  if (text && minutes && target && keep) {
    commitmentDraft = {
      text: text.value,
      minutes: minutes.value,
      target: target.value,
      keep: keep.checked,
    };
  }
  const focused = [text, minutes, target, keep].find((field) => field === document.activeElement);
  const selection = focused && focused === text
    ? [text.selectionStart, text.selectionEnd, text.selectionDirection]
    : null;

  el.innerHTML = `
    <header class="panel-head">
      <h1>Today</h1>
      <p class="muted">Journey for ${todayISO()} · ${used|0}m / ${daily|0}m day soft cap · ${cap}h week${
        (() => {
          const mk = today.filter((c) => c.mustKeep && c.status === "pending");
          if (!mk.length) return "";
          const mkMin = mk.reduce(
            (a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0),
            0
          );
          return ` · ${mk.length} must-keep (~${mkMin|0}m)`;
        })()
      }</p>
    </header>
    ${
      nextThing
        ? (() => {
            const nextTarget = state.targets.find((t) => t.id === nextThing.targetId);
            const metric = nextTarget?.metrics?.[0];
            const canCheckIn = nextTarget && nextTarget.status === "active" && metric;
            return `<section class="one-thing" aria-label="Next commitment">
          <p class="one-thing-label">One thing</p>
          <div class="one-thing-card">
            <div class="commit-main">
              <strong>${escapeHtml(nextThing.text)}</strong>
              <span class="muted">${nextThing.estimateMin}m${
                nextTarget ? ` · ${escapeHtml(nextTarget.title)}` : ""
              }</span>
            </div>
            <button type="button" class="primary" data-action="done-commit" data-id="${nextThing.id}">Done</button>
          </div>
          ${
            canCheckIn
              ? `<div class="one-thing-checkin">
              <label class="form-label">Log ${escapeHtml(metric.name || "progress")} (${escapeHtml(metric.unit || "")})
                <input id="today-metric-value" type="number" step="any" value="${Number.isFinite(metric.current) ? metric.current : ""}" />
              </label>
              <p class="muted">Now ${Number.isFinite(metric.current) ? metric.current : "—"} → ${Number.isFinite(metric.target) ? metric.target : "—"} · ~${metricProgressPct(metric)}%</p>
              <button type="button" data-action="today-log-metric" data-id="${nextTarget.id}">Log check-in</button>
            </div>`
              : ""
          }
        </section>`;
          })()
        : ""
    }
    <div class="capacity-card">
      <h2>Time consciousness</h2>
      <div class="capacity-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${fillPct}" aria-label="Day plan fill">
        <div class="capacity-meter-fill ${meterClass(ratio)}" style="width:${fillPct}%"></div>
      </div>
      <p class="ally-line">${allyTimeMessage(daily, used, reading)}</p>
      ${
        reading.measured
          ? `<p class="muted usage-window">${escapeHtml(reading.explanation)}</p>`
          : reading.manualMinutes > 0
            ? `<p class="muted usage-window">${escapeHtml(reading.explanation)}</p>`
            : ""
      }
      ${
        (() => {
          const note = attentionMismatchNote(used, reading.measured ? reading.minutes : 0);
          return note ? `<p class="ally-line muted">${escapeHtml(note)}</p>` : "";
        })()
      }
      ${
        state.ui.dailyIntention
          ? `<p class="ally-line intention-chip">Today’s intention: <strong>${escapeHtml(state.ui.dailyIntention)}</strong>
             <span class="icon-actions">${secondaryIcon("Edit", "edit", 'data-action="open-checkin"')}
             ${secondaryIcon("Clear", "clear", 'data-action="clear-intention"')}</span></p>`
          : `<p class="ally-line"><button type="button" class="${leadClass}" data-action="open-checkin">Set today’s intention</button></p>`
      }
      ${
        state.ui.dailyNote
          ? `<p class="muted intention-chip">Note: ${escapeHtml(state.ui.dailyNote)}</p>`
          : ""
      }
      ${
        focusRemainingLabel()
          ? `<p class="ally-line">Focus session: <strong id="today-focus-remaining">${focusRemainingLabel()}</strong> left.
             <span class="icon-actions">
             ${
               isFocusPaused()
                 ? `<button type="button" class="primary" data-action="resume-focus">Resume</button>`
                 : `${secondaryIcon("Pause", "pause", 'data-action="pause-focus"')}
                    ${secondaryIcon("+10m", "extend", 'data-action="extend-focus-10"')}`
             }
             ${secondaryIcon("End early", "end", 'data-action="end-focus"')}</span></p>`
          : `<p class="ally-line row">
               <button type="button" data-action="start-focus-15">Focus 15m</button>
               <button type="button" data-action="start-focus-25">Focus 25m</button>
               <button type="button" class="${leadClass}" data-action="start-focus-50">Focus 50m</button>
             </p>
             <details class="custom-focus">
               <summary>Custom duration</summary>
               <form id="custom-focus-form" class="row">
                 <label for="custom-focus-min">Minutes (1–180)</label>
                 <input id="custom-focus-min" type="number" min="1" max="180" step="1" required value="${state.ui.customFocusMinutes}" style="width:5rem" />
                 <button type="submit">Start custom focus</button>
               </form>
               <p class="muted">OS app blocking is not available in this build.</p>
             </details>`
      }
    </div>
    ${
      !check.ok
        ? `<div class="banner danger">${errorLabel(check.error)} ${secondaryIcon("Force replan", "notice", 'data-action="replan"')}</div>`
        : ""
    }
    ${
      (() => {
        const notices = [];
        if (state.blockRules.some((r) => r.armed)) {
          notices.push(
            `<div class="banner focus-armed">Focus rules armed — distractions you listed stay off-limits. ${secondaryIcon("Manage blocks", "notice", 'data-action="goto-blocks"')}</div>`
          );
        }
        if (!isReady(state)) {
          notices.push(
            `<div class="banner warn">Finish Setup so AIly can guide your full journey. ${secondaryIcon("Continue tutorial", "setup", 'data-action="open-tutorial"')}</div>`
          );
        }
        if (invalidCommitments.length) {
          notices.push(`<div class="banner warn">
      <strong>AIly quarantined ${invalidCommitments.length} invalid saved commitment${invalidCommitments.length === 1 ? "" : "s"}.</strong>
      They cannot block today’s plan. Recreate anything you still need, then remove these damaged records.
      <ul>${invalidCommitments.slice(0, 3).map((item) => `<li><strong>${escapeHtml(item.text)}</strong> — ${escapeHtml(item.reason)}</li>`).join("")}</ul>
      ${invalidCommitments.length > 3 ? `<p>And ${invalidCommitments.length - 3} more.</p>` : ""}
      ${secondaryIcon("Remove quarantined items", "notice", 'data-action="discard-invalid-commitments"')}
    </div>`);
        }
        if (check.ok) {
          notices.push(
            `<div class="banner ok">Plan fits capacity · <strong>${Math.max(0, Math.round(daily - used))}m</strong> soft room left today.</div>`
          );
        }
        const stale = stalePendingCommitments(state.commitments || [], todayISO());
        if (stale.length) {
          const mins = stale.reduce(
            (a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0),
            0
          );
          notices.push(`<div class="banner warn"><strong>${stale.length}</strong> open item${
            stale.length === 1 ? "" : "s"
          } from earlier days (~${mins|0}m). Recover with honesty — not guilt.
          <button type="button" class="primary" data-action="pull-stale-today">Pull to today</button>
          ${secondaryIcon("Drop stale", "notice", 'data-action="drop-stale"')}
        </div>`);
        }
        const overs = softCapOverTargets();
        if (overs.length && check.ok) {
          notices.push(`<div class="banner warn">Soft-cap pressure: ${overs
            .map((o) => escapeHtml(o.title))
            .join(", ")} at/over weekly soft hours. Consider replan or drop optional work.</div>`);
        }
        if (isMorningLocal() && isReady(state) && state.ui.lastCheckInDate !== todayISO()) {
          notices.push(
            `<div class="banner warn">Set today’s intention. <button type="button" class="primary" data-action="open-checkin">Check in</button></div>`
          );
        }
        if (isEveningLocal() && pendingReviewCount() > 0) {
          notices.push(
            `<div class="banner warn">Evening check — ${pendingReviewCount()} open commitment${pendingReviewCount() === 1 ? "" : "s"}. ${secondaryIcon("Review with honesty", "notice", 'data-action="goto-review"')}</div>`
          );
        }
        if (backupIsStale()) {
          notices.push(
            `<div class="banner warn">Take AIly with you — export a backup so this journey isn’t only in this browser. <button type="button" class="primary" data-action="export-backup">Export backup</button></div>`
          );
        }
        if (!notices.length) return "";
        const noticeLabel = `${notices.length} notice${notices.length === 1 ? "" : "s"}`;
        return `<details class="today-notices">
          <summary aria-expanded="false" aria-label="${noticeLabel}">${icon("notice")}<span>${noticeLabel}</span></summary>
          ${notices.join("")}
        </details>`;
      })()
    }
    ${(() => {
      const item = (label, action) => `<button type="button" role="menuitem" tabindex="-1" data-action="${action}">${icon(action)}<span>${label}</span></button>`;
      const share = today.length ? item("Export plan", "export-today-plan") + item("Copy plan", "copy-today-plan") : "";
      const tidy = [
        today.some(c => c.status === "pending") ? item("Move open → tomorrow", "defer-pending-tomorrow") : "",
        today.some(c => c.status === "done") ? item("Drop done from list", "hide-done-today") : "",
        allyProposal ? item("Clear proposal", "ally-clear") : "",
      ].join("");
      const undo = undoStack[0]?.type === "ally-accept" || undoStack[0]?.type === "replan"
        ? secondaryIcon("Undo accepted plan change", "undo", 'data-action="undo"') : "";
      const group = (label, id, contents) => contents ? `<div role="group" aria-labelledby="${id}"><h3 class="today-menu-label" id="${id}">${label}</h3>${contents}</div>` : "";
      return `<div class="today-toolbar icon-row"><button type="button" class="plan-tools-toggle icon-button icon-control" aria-label="Add to plan" data-label="Add to plan" id="add-to-plan-toggle" aria-expanded="${planOpen ? "true" : "false"}" aria-controls="plan-tools-panel">${icon("add")}</button>${undo}${share || tidy ? `<button type="button" id="today-more-toggle" class="icon-button icon-control" aria-label="More options" data-label="More options" aria-haspopup="menu" aria-expanded="false" aria-controls="today-more-menu">${icon("more")}</button><div id="today-more-menu" class="today-more-menu" role="menu" aria-label="More options" hidden>${group("Share plan", "today-share-label", share)}${group("Tidy today", "today-tidy-label", tidy)}</div>` : ""}</div>`;
    })()}
    <div id="plan-tools-panel" class="plan-tools-panel"${planOpen ? "" : " hidden"}>
    <div class="row">
      ${leadClass === "primary" ? `<button type="button" class="primary" data-action="ally-propose">Ask AIly to propose a plan</button>` : secondaryIcon("Ask AIly to propose a plan", "ally-propose", 'data-action="ally-propose"')}
      ${secondaryIcon("Clone yesterday", "clone-yesterday", 'data-action="clone-yesterday"')}
    </div>
    ${
      allyProposal
        ? `<div class="capacity-card ally-propose-card">
             <h2>Ally proposal (local, not cloud)</h2>
             <p class="ally-line">${escapeHtml(allyProposal.summary)}</p>
             ${(() => {
               const explained = explainPlanChange({
                 proposals: allyProposal.proposals,
                 weeklyCapacityHours: cap,
                 nightsPerWeek: state.user.nightsPerWeek,
                 existingToday: today,
                 targets: state.targets,
               });
               return `<p class="ally-line">${escapeHtml(explained.capacity)}</p>
               <p class="muted">${escapeHtml(explained.priorities)}</p>
               <p class="muted">${escapeHtml(explained.targets)} Proposal only. Accepting does not change usage or block consent.</p>`;
             })()}
             <ul class="list">
               ${allyProposal.proposals
                 .map(
                   (p, i) => `<li>
                   <strong>${escapeHtml(p.text)}</strong>
                   <span class="muted">${p.estimateMin}m · ${escapeHtml(state.targets.find((t) => t.id === p.targetId)?.title || "?")}${p.mustKeep ? " · must-keep" : ""}</span>
                   <span class="muted">${escapeHtml(p.reason || "")}</span>
                   <button type="button" class="primary" data-action="ally-accept-one" data-index="${i}">Add</button>
                 </li>`
                 )
                 .join("") || "<li class='muted'>Nothing to propose right now.</li>"}
             </ul>
             ${
               allyProposal.proposals.length
                 ? (() => {
                     const preview = acceptAllPreviewFromState(allyProposal.proposals);
                     const skipBits = preview.skipped.length
                       ? preview.skipped
                           .map(
                             (s) =>
                               `${escapeHtml((s.text || "item").slice(0, 48))} — ${escapeHtml(skipReasonLabel(s.reason))}`
                           )
                           .join("; ")
                       : "";
                     return `<div class="ally-accept-preview">
                       <p class="ally-line">Accepting all would add <strong>${preview.added.length}</strong> (~${preview.addedMin}m)${
                         preview.skipped.length
                           ? `; skip <strong>${preview.skipped.length}</strong>`
                           : ""
                       }. After: ~${Math.round(preview.remainingMin)}m room left.</p>
                       ${skipBits ? `<p class="muted">Would skip: ${skipBits}</p>` : ""}
                       <button type="button" class="primary" data-action="ally-accept-all" ${
                         preview.added.length ? "" : "disabled"
                       }>Add ${preview.added.length} that fit</button>
                     </div>`;
                   })()
                 : ""
             }
           </div>`
        : ""
    }
    <div class="row quick-chips" aria-label="Quick commitment templates">
      <button type="button" class="chip" data-action="quick-commit" data-text="Deep work block" data-min="50">Deep work 50m</button>
      <button type="button" class="chip" data-action="quick-commit" data-text="Admin / email batch" data-min="25">Admin 25m</button>
      <button type="button" class="chip" data-action="quick-commit" data-text="Move body / break" data-min="15">Break 15m</button>
      <button type="button" class="chip" data-action="quick-commit" data-text="Review + close loops" data-min="30">Review 30m</button>
      <button type="button" class="chip" data-action="quick-commit" data-text="Learn / read with intention" data-min="30">Learn 30m</button>
    </div>
    <div class="row commitment-form">
      <input id="new-commit-text" placeholder="Next commitment…" />
      <select id="new-commit-target">${state.targets
        .filter((t) => t.status === "active")
        .map((t) => {
          const rem = softCapRemainingHours(t.id);
          const remLabel = rem == null ? "" : ` · ~${rem.toFixed(1)}h left`;
          return `<option value="${t.id}">${escapeHtml(t.title)}${remLabel}</option>`;
        })
        .join("")}</select>
      <input id="new-commit-min" type="number" min="15" step="15" value="30" style="width:5rem" />
      <label class="chk"><input type="checkbox" id="new-commit-keep" /> must-keep</label>
      <button type="button" class="${leadClass}" data-action="add-commit">Add</button>
    </div>
    </div>
    <ul class="list today-rest">
      ${rankCommitments(today)
        .filter((c) => !nextThing || c.id !== nextThing.id)
        .map((c) => {
          const t = state.targets.find((x) => x.id === c.targetId);
          return `<li class="commit-row${c.mustKeep ? " is-must-keep" : ""}${c.status === "done" ? " is-done" : ""}">
            <div class="commit-main">
              <strong>${escapeHtml(c.text)}</strong>
              <span class="muted">${c.estimateMin}m${c.status === "done" ? " · done" : ""}</span>
            </div>
            ${
              c.status !== "done"
                ? `<button type="button" data-action="done-commit" data-id="${c.id}">Done</button>`
                : ""
            }
            <details class="commit-overflow">
              <summary class="icon-control" data-label="More actions" aria-label="More actions">${icon("more")}</summary>
              <div class="commit-overflow-menu">
                ${
                  c.status !== "done"
                    ? `<button type="button" data-action="edit-commit" data-id="${c.id}">Edit</button>
                       <button type="button" data-action="estimate-minus" data-id="${c.id}" title="-15 minutes">-15m</button>
                       <button type="button" data-action="estimate-plus" data-id="${c.id}" title="+15 minutes">+15m</button>
                       <button type="button" data-action="toggle-must-keep" data-id="${c.id}">${c.mustKeep ? "Unprotect" : "Must-keep"}</button>
                       <button type="button" data-action="prio-up" data-id="${c.id}" title="Less important (sacrifice first)">P+</button>
                       <button type="button" data-action="prio-down" data-id="${c.id}" title="More important">P-</button>
                       ${
                         c.status === "pending"
                           ? `<button type="button" data-action="defer-one-tomorrow" data-id="${c.id}" title="Move to tomorrow">${icon("defer-pending-tomorrow")}<span>Tomorrow</span></button>
                              <button type="button" data-action="copy-one-tomorrow" data-id="${c.id}" title="Copy to tomorrow">+tmr</button>`
                           : ""
                       }`
                    : ""
                }
                <span class="muted">${escapeHtml(t?.title || "?")} · p${c.priority|0}</span>
                <button type="button" data-action="drop-commit" data-id="${c.id}">Drop</button>
              </div>
            </details>
          </li>`;
        })
        .join("") || (nextThing ? "" : emptyTodayCta())}
    </ul>
  `;
  el.querySelectorAll(".today-notices").forEach((details) => {
    const summary = details.querySelector("summary");
    const syncNoticeExpanded = () => {
      summary?.setAttribute("aria-expanded", details.open ? "true" : "false");
    };
    syncNoticeExpanded();
    details.addEventListener("toggle", syncNoticeExpanded);
  });
  $("#custom-focus-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("#custom-focus-min");
    const minutes = input?.valueAsNumber;
    if (!input?.reportValidity() || !Number.isInteger(minutes) || minutes < 1 || minutes > 180) return;
    startFocusMinutes(minutes, { rememberCustom: true });
  });
  $("#add-to-plan-toggle")?.addEventListener("click", () => {
    planToolsExpanded = !planOpen;
    renderToday();
    $("#add-to-plan-toggle")?.focus();
  });
  const moreTrigger = $("#today-more-toggle");
  const moreMenu = $("#today-more-menu");
  const openTodayMenu = () => {
    moreMenu.hidden = false;
    moreMenu.classList.remove("menu-up");
    moreTrigger.setAttribute("aria-expanded", "true");
    const row = moreTrigger.closest(".today-toolbar").getBoundingClientRect();
    const { width, height, top } = moreMenu.getBoundingClientRect();
    const nav = document.querySelector("nav.side");
    const navRect = nav?.getBoundingClientRect();
    const navStyle = nav && getComputedStyle(nav);
    const bottom = navRect?.height && ["fixed", "sticky"].includes(navStyle.position) && navStyle.visibility !== "hidden"
      && navRect.top > 0 && navRect.top < innerHeight ? navRect.top : innerHeight;
    moreMenu.classList.toggle("menu-up", top + height > bottom);
    moreMenu.style.left = `${Math.max(8 - row.left, Math.min(moreTrigger.getBoundingClientRect().left - row.left, innerWidth - 8 - width - row.left))}px`;
    moreMenu.querySelector('[role="menuitem"]')?.focus();
  };
  moreTrigger?.addEventListener("click", () => {
    if (moreMenu.hidden) openTodayMenu();
    else closeTodayMenu(true);
  });
  moreTrigger?.addEventListener("keydown", event => {
    if (["ArrowDown", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      openTodayMenu();
    }
  });
  moreMenu?.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeTodayMenu(true);
    } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const items = [...moreMenu.querySelectorAll('[role="menuitem"]')];
      const index = items.indexOf(document.activeElement);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    } else if (event.key === "Tab") closeTodayMenu(true);
  });
  $("#new-commit-text")?.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      document.querySelector('[data-action="add-commit"]')?.click();
    }
  });
  $("#today-metric-value")?.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      document.querySelector('[data-action="today-log-metric"]')?.click();
    }
  });
  el.querySelectorAll(".commit-overflow").forEach((rowMenu) => {
    rowMenu.addEventListener("toggle", () => {
      if (!rowMenu.open) return;
      el.querySelectorAll(".commit-overflow[open]").forEach((other) => {
        if (other !== rowMenu) other.open = false;
      });
    });
  });

  if (commitmentDraft && $("#new-commit-text")) {
    $("#new-commit-text").value = commitmentDraft.text;
    $("#new-commit-min").value = commitmentDraft.minutes;
    $("#new-commit-keep").checked = commitmentDraft.keep;
    const select = $("#new-commit-target");
    if (Array.from(select.options).some((option) => option.value === commitmentDraft.target)) {
      select.value = commitmentDraft.target;
    }
    if (focused && planOpen) {
      const replacement = document.getElementById(focused.id);
      replacement.focus({ preventScroll: true });
      if (selection) replacement.setSelectionRange(...selection);
    }
  }
}

function renderTargets() {
  const el = $("#panel-targets");
  const active = state.targets.filter((t) => t.status === "active");
  const softCheck = checkSoftCapSum(softCaps(), state.user.weeklyCapacityHours);
  const hideCompleted = state.ui.hideCompletedTargets !== false;
  const sortedTargets = state.targets
    .filter((t) => !hideCompleted || t.status !== "completed")
    .slice()
    .sort((a, b) => {
      const order = { active: 0, paused: 1, completed: 2 };
      const sa = order[a.status] ?? 9;
      const sb = order[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      return metricProgressPct(a.metrics?.[0]) - metricProgressPct(b.metrics?.[0]);
    });
  const completedCount = state.targets.filter((t) => t.status === "completed").length;
  el.innerHTML = `
    <header class="panel-head">
      <h1>Targets</h1>
      <p class="muted">What you're journeying toward — with real metrics.</p>
    </header>
    ${
      !softCheck.ok
        ? `<div class="banner warn">Soft caps sum to <strong>${softCheck.sum.toFixed(1)}h</strong> over weekly <strong>${softCheck.weekly}h</strong>. Capacity checks will fail until you lower soft hours.
             <button type="button" class="primary" data-action="scale-soft-caps">Scale to fit weekly</button></div>`
        : softCheck.sum > 0
          ? `<p class="muted">Soft caps: ${softCheck.sum.toFixed(1)}h of ${softCheck.weekly}h weekly.
               <button type="button" data-action="share-soft-evenly">Share evenly</button></p>`
          : active.length >= 2
            ? `<p class="muted"><button type="button" data-action="share-soft-evenly">Share weekly soft hours evenly</button></p>`
            : ""
    }
    ${
      completedCount
        ? `<p class="muted">${completedCount} completed hidden=${hideCompleted ? "yes" : "no"}.
             <button type="button" data-action="toggle-hide-completed">${
               hideCompleted ? "Show completed" : "Hide completed"
             }</button></p>`
        : ""
    }
    ${
      !active.length
        ? `<div class="empty-hero">
             <img src="assets/logo.svg" width="64" height="64" alt="" />
             <h2>Start with one real target</h2>
             <p class="muted">AIly protects time for something measurable — not a vague wish. Name it, set a metric, then plan Today.</p>
           </div>`
        : ""
    }
    <form id="target-form" class="card form">
      <h2>${active.length ? "New target" : "Your first target"}</h2>
      <label>Title <input name="title" required placeholder="Ship side project v1" /></label>
      <label>Metric name <input name="metric" required placeholder="shippable increments" /></label>
      <label>Unit <input name="unit" required placeholder="items" value="items" /></label>
      <div class="row">
        <label>Baseline <input name="baseline" type="number" value="0" required /></label>
        <label>Target <input name="target" type="number" value="10" required /></label>
        <label>Soft hours/week <input name="soft" type="number" min="0" step="0.5" placeholder="optional" /></label>
      </div>
      <button class="primary" type="submit">Create target</button>
    </form>
    <ul class="list">
      ${sortedTargets
        .map((t) => {
          const m = t.metrics[0];
          const pct = metricProgressPct(m);
          return `<li class="target-card">
            <div class="target-card-main">
              <strong>${escapeHtml(t.title)}</strong>
              <span class="muted">${escapeHtml(m?.name || "")}: ${m?.current ?? "—"} / ${m?.target ?? "—"} ${escapeHtml(m?.unit || "")}${
                m
                  ? metricIsUpward(m)
                    ? " · ↑ higher is better"
                    : " · ↓ lower is better"
                  : ""
              }</span>
              <div class="capacity-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Target progress">
                <div class="capacity-meter-fill" style="width:${pct}%"></div>
              </div>
              <span class="muted">${pct}% of the journey</span>
              ${
                t.status === "active"
                  ? `<span class="muted">Today pending: <strong>${todayPendingMinForTarget(t.id)|0}m</strong>${
                      t.softCapacityHours != null
                        ? ` · ~${softCapRemainingHours(t.id)?.toFixed(1) ?? "?"}h soft left`
                        : ""
                    }</span>`
                  : ""
              }
            </div>
            <div class="row">
              ${t.softCapacityHours != null ? `<span class="tag">${t.softCapacityHours}h soft</span>` : ""}
              <span class="tag">${t.status || "active"}</span>
              ${
                t.status === "active"
                  ? `<button type="button" data-action="bump-metric" data-id="${t.id}">+ progress</button>
                     <button type="button" data-action="nudge-metric-back" data-id="${t.id}">Reduce progress</button>
                     <button type="button" data-action="snap-metric-goal" data-id="${t.id}">Snap to goal</button>
                     <button type="button" data-action="set-metric" data-id="${t.id}">Set value</button>
                     <button type="button" data-action="edit-step" data-id="${t.id}">Step size</button>
                     <button type="button" data-action="rename-target" data-id="${t.id}">Rename</button>
                     <button type="button" data-action="edit-soft" data-id="${t.id}">Soft hours</button>
                     <button type="button" data-action="duplicate-target" data-id="${t.id}">Duplicate</button>
                     <button type="button" data-action="pause-target" data-id="${t.id}">Pause</button>
                     <button type="button" data-action="complete-target" data-id="${t.id}">Complete</button>`
                  : `<button type="button" data-action="rename-target" data-id="${t.id}">Rename</button>
                     <button type="button" data-action="duplicate-target" data-id="${t.id}">Duplicate</button>
                     <button type="button" data-action="activate-target" data-id="${t.id}">Reactivate</button>`
              }
            </div>
          </li>`;
        })
        .join("") || ""}
    </ul>
  `;
  $("#target-form")?.addEventListener("submit", onCreateTarget);
}

function isEveningLocal() {
  const h = new Date().getHours();
  return h >= 17 || h < 5;
}

function pendingReviewCount() {
  const d = todayISO();
  return state.commitments.filter(
    (c) => c.planDate === d && c.status === "pending"
  ).length;
}

function renderReview() {
  const el = $("#panel-review");
  const d = todayISO();
  const list = state.commitments.filter((c) => c.planDate === d && c.status !== "dropped");
  const pending = list.filter((c) => c.status === "pending");
  const done = list.filter((c) => c.status === "done");
  const week = weekJourneyStats(state);
  const breakdown = weekDayBreakdown(state);
  const streak = intentionStreak(state, d);
  const plannedToday = list.reduce((a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0), 0);
  const doneToday = done.reduce((a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0), 0);
  const reading = usageReading();
  const attentionLabel = reading.measured
    ? `${reading.minutes | 0}m · ${escapeHtml(reading.windowLabel)}`
    : "not measured";
  el.innerHTML = `
    <header class="panel-head">
      <h1>Review</h1>
      <p class="muted">Did today's time match your targets?</p>
    </header>
    ${
      state.ui.dailyIntention
        ? `<div class="capacity-card"><p class="ally-line">You intended: <strong>${escapeHtml(state.ui.dailyIntention)}</strong>. Did your time match?</p>
           ${state.ui.dailyNote ? `<p class="muted">Note: ${escapeHtml(state.ui.dailyNote)}</p>` : ""}
           </div>`
        : ""
    }
    <div class="capacity-card">
      <h2>Today close-out</h2>
      <p class="ally-line">Planned <strong>${plannedToday|0}m</strong> · closed <strong>${doneToday|0}m</strong> · open <strong>${pending.length}</strong> · attention <strong>${attentionLabel}</strong>.</p>
      <p class="muted usage-window">${escapeHtml(reading.explanation)} Week totals below count saved samples on this device only — not a full day on every device.</p>
    </div>
    <div class="capacity-card">
      <h2>This week (from ${week.start})</h2>
      <p class="ally-line">
        Planned <strong>${week.plannedMin|0}m</strong> · done <strong>${week.doneMin|0}m</strong>
        (${week.doneCount} closed, ${week.openCount} still open) · logged attention <strong>${week.usageMin|0}m</strong>
        · break-glass <strong>${week.glass}</strong>.
      </p>
      <p class="ally-line">${escapeHtml(weekReflection(week))}</p>
      ${streak > 0 ? `<p class="muted">Check-in streak: <strong>${streak}</strong> day${streak === 1 ? "" : "s"}.</p>` : ""}
      <ul class="list week-day-list">
        ${breakdown.days
          .map((day) => {
            const label = day.date === d ? "Today" : day.date.slice(5);
            const donePct =
              day.plannedMin > 0 ? Math.min(100, Math.round((day.doneMin / day.plannedMin) * 100)) : 0;
            return `<li>
              <strong>${label}</strong>
              <span class="muted">${day.plannedMin|0}m plan · ${day.doneMin|0}m done · ${day.openCount} open</span>
              <div class="capacity-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${donePct}" aria-label="Day completion">
                <div class="capacity-meter-fill ${meterClass(day.plannedMin > 0 ? day.doneMin / day.plannedMin : 0)}" style="width:${donePct}%"></div>
              </div>
            </li>`;
          })
          .join("")}
      </ul>
      <p class="muted">Numbers stay on this device. Use them to notice patterns — not to shame yourself.</p>
      <div class="row">
        <button type="button" data-action="copy-summary">Copy honesty summary</button>
        <button type="button" data-action="export-week-summary">Export week text</button>
      </div>
    </div>
    <p class="muted">Today: ${done.length} done · ${pending.length} still open</p>
    ${
      pending.length
        ? `<div class="row">
             <button type="button" data-action="review-all-done-metric">All done + metric</button>
             <button type="button" data-action="review-all-noimpact">All no-impact</button>
             <button type="button" data-action="defer-pending-tomorrow">Move open to tomorrow</button>
           </div>`
        : ""
    }
    <ul class="list">
      ${list
        .map(
          (c) => `<li class="review-item" data-id="${c.id}">
          <strong>${escapeHtml(c.text)}</strong>
          <div class="row">
            ${
              c.status === "pending"
                ? `<button type="button" data-action="review-done" data-id="${c.id}">Done + metric</button>
                   <button type="button" data-action="review-noimpact" data-id="${c.id}">No impact</button>`
                : `<span class="tag">closed</span>
                   <button type="button" data-action="reopen-commit" data-id="${c.id}">Reopen</button>`
            }
            <span class="muted">${c.status}</span>
          </div>
        </li>`
        )
        .join("") || "<li class='muted'>Nothing to review for today. Plan something on Today first.</li>"}
    </ul>
  `;
}

function usageGrantedBannerHtml() {
  const pendingMs = usageTracker?.pendingMs?.() || 0;
  const pendingMin = Math.floor(pendingMs / 60000);
  const pendingSec = Math.floor((pendingMs % 60000) / 1000);
  if (usesNativeUsage) {
    if (usesAndroidUsage) {
      return `Android usage access confirmed. Showing ${platformUsageSamples.length} local OS total${platformUsageSamples.length === 1 ? "" : "s"}; status: ${escapeHtml(platformUsageStatus)}.`;
    }
    return `Windows foreground tracking on. Showing ${platformUsageSamples.length} local session total${platformUsageSamples.length === 1 ? "" : "s"} since AIly opened; status: ${escapeHtml(platformUsageStatus)}.`;
  }
  return `Usage on. Session tracker is active for <strong>AIly</strong> while this tab is visible and focused.${
    usageTracker?.isRunning?.()
      ? ` Live buffer ~${pendingMin}m ${pendingSec}s (flushes in whole minutes).`
      : ""
  }`;
}

function usageTotalsInnerHtml() {
  const reading = usageReading();
  const measuredRows = reading.measured
    ? allUsageSamples().filter((sample) => sample?.source === reading.source
        && (reading.source !== "web-session" || sample.visitId === usageVisitId))
    : [];
  const byApp = summarizeDayByApp(measuredRows, todayISO());
  const measuredTotal = Math.max(1, reading.minutes || 0);
  return `<h2>Today’s logged attention</h2>
      <p class="ally-line"><strong data-usage-total-mins>${reading.measured ? `${reading.minutes | 0}m` : "Not measured"}</strong>
        <span class="usage-window-label">${escapeHtml(reading.windowLabel)}</span>.
        ${reading.manualMinutes > 0 ? `Saved notes ${reading.manualMinutes | 0}m are not part of that measurement. ` : ""}
        Does that match how you meant to spend the day?</p>
      <p class="muted usage-window">${escapeHtml(reading.explanation)}</p>
      ${
        byApp.length
          ? `<p class="muted">Share of this measured window</p><div class="usage-bars">${byApp
              .map(
                (row) => `<div class="usage-bar-row" title="${escapeHtml(row.app)}">
                  <div>
                    <div>${escapeHtml(row.app)}</div>
                    <div class="usage-bar-track" role="meter" aria-label="${escapeHtml(row.app)} share of ${escapeHtml(reading.windowLabel)}" aria-valuemin="0" aria-valuemax="${measuredTotal}" aria-valuenow="${Math.min(measuredTotal, row.mins)}" aria-valuetext="${row.mins|0} minutes of ${reading.minutes|0} measured minutes"><div class="usage-bar-fill" style="width:${Math.min(100, Math.round((row.mins / measuredTotal) * 100))}%"></div></div>
                  </div>
                  <div class="usage-bar-mins">${row.mins|0}m</div>
                </div>`
              )
              .join("")}</div>`
          : reading.measured
            ? `<p class="muted">No measured app totals yet. Use AIly for a full minute or refresh native totals. Manual notes remain separate.</p>`
            : `<p class="muted" data-usage-gap>Measurement unavailable for this window. ${escapeHtml(reading.explanation)}</p>`
      }`;
}

/** Sample-only refresh: update banner + totals without remounting #usage-form. */
function paintUsageTotals() {
  const el = $("#panel-usage");
  if (!el || !state.tutorial.permissions.usage) {
    renderUsage();
    return;
  }
  const banner = el.querySelector("[data-usage-banner]");
  const totals = el.querySelector("[data-usage-totals]");
  if (!banner || !totals || !$("#usage-form")) {
    renderUsage();
    return;
  }
  banner.innerHTML = usageGrantedBannerHtml();
  totals.innerHTML = usageTotalsInnerHtml();
}

function renderUsage() {
  const el = $("#panel-usage");
  const granted = state.tutorial.permissions.usage;
  const reading = usageReading();
  el.innerHTML = `
    <header class="panel-head">
      <h1>Usage</h1>
      <p class="muted">${escapeHtml(usageBackendHonesty(usageBackend))}</p>
    </header>
    <p class="muted">Backend: <strong>${escapeHtml(usageBackend.label)}</strong> · <code>${escapeHtml(usageBackend.id)}</code></p>
    ${
      granted
        ? `<div class="banner ok" data-usage-banner>${usageGrantedBannerHtml()}</div>
           <div class="capacity-card" data-usage-totals>
             ${usageTotalsInnerHtml()}
           </div>
           <form id="usage-form" class="row">
             <input name="app" placeholder="App name (e.g. YouTube)" required />
             <input name="mins" type="number" min="1" value="15" style="width:5rem" />
             <button class="primary" type="submit">Log sample usage</button>
           </form>
           <div class="row">
             ${usesNativeUsage ? `<button type="button" data-action="refresh-platform-usage">Refresh ${usesWindowsUsage ? "Windows session" : "Android totals"}</button>` : ""}
             <button type="button" data-action="flush-usage" ${usageTracker?.isRunning?.() ? "" : "disabled"}>Flush live buffer now</button>
             <button type="button" data-action="clear-usage-today" ${(state.usageSamples || []).some((u) => u?.ts?.startsWith(todayISO())) ? "" : "disabled"}>Clear today’s saved samples</button>
             <button type="button" data-action="clear-usage" ${(state.usageSamples || []).length ? "" : "disabled"}>Clear all saved samples</button>
           </div>
           ${usesNativeUsage ? `<p class="muted">${usesWindowsUsage ? "Windows foreground totals cover this installed AIly session only and contain process names, never window titles or full paths." : "Android totals are read live from the OS."} They are not copied into AIly backups. Saved manual samples remain removable below.</p>` : ""}
           <ul class="list">${(state.usageSamples || [])
             .slice(0, 20)
             .map(
               (u, i) => `<li>
                 ${escapeHtml(u.app)} · ${u.mins}m · ${u.ts.slice(0, 16).replace("T", " ")}
                 <button type="button" data-action="remove-usage-sample" data-index="${i}">Remove</button>
               </li>`
             )
             .join("") || "<li class='muted'>No saved manual/session samples.</li>"}</ul>`
        : `<div class="banner warn">${
            nativeUsageConsentPending
              ? "Finish the Android Usage Access choice, then return to AIly."
              : "Grant usage in Setup / tutorial chapter “Attention map”."
          }</div>
           <p class="muted usage-window"><strong>Not measured</strong> <span class="usage-window-label">not measured</span>. ${escapeHtml(reading.explanation)}</p>
           <button type="button" class="primary" data-action="grant-usage">${usesAndroidUsage ? "Open Android usage access" : usesWindowsUsage ? "Start Windows foreground tracking" : "Grant usage tracking"}</button>`
    }
  `;
  $("#usage-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const app = String(fd.get("app"));
    const mins = Number(fd.get("mins"));
    const blocked = isAppBlocked(state.blockRules || [], app);
    if (blocked) {
      const ok = confirm(
        `${app} matches an armed off-limits rule. Log this attention honestly anyway? (No shame — clarity only.)`
      );
      if (!ok) return;
      appendAudit(state, "usage.blocked_sample", app);
    }
    const result = appendUsageSample(state.usageSamples || [], { app, mins });
    if (!result.added) {
      showToast("Enter a valid app and minutes.", "error");
      return;
    }
    state.usageSamples = result.samples;
    appendAudit(state, "usage.sample", app);
    persist();
    showToast(
      blocked
        ? "Logged. Noticing off-limits time is part of the journey."
        : "Usage sample logged.",
      "ok",
      4000
    );
  });
}

function paintBlocks(element) {
  blocksViewModule.renderBlocksPanel({
    element,
    state,
    canArm: canArmBlocks(state),
    focusRemaining: focusRemainingLabel(),
    today: todayISO(),
    onAddRule: addBlockRule,
    onTryOpen: tryOpenBlockedApp,
  });
  element.removeAttribute("aria-busy");
}

function renderBlocks() {
  const element = $("#panel-blocks");
  if (blocksViewModule) {
    paintBlocks(element);
    return;
  }
  element.setAttribute("aria-busy", "true");
  element.innerHTML = "<p class='muted'>Loading Blocks…</p>";
  blocksViewPromise ||= import("./block-view.js");
  void blocksViewPromise
    .then((module) => {
      blocksViewModule = module;
      if (state.ui.tab === "blocks") paintBlocks(element);
    })
    .catch(() => renderDeferredLoadError(element, "Blocks"));
}

function addBlockRule({ app, mode, delaySec }) {
  if (!app) {
    showToast("Enter an app key.", "error");
    return;
  }
  const result = upsertBlockRule(state.blockRules || [], {
    id: uid(),
    appKeys: [app],
    mode,
    delaySec,
  });
  state.blockRules = result.rules;
  appendAudit(
    state,
    result.merged ? "block.rule_merge" : "block.rule_add",
    `${app}@${delaySec}s`
  );
  persist();
  showToast(
    result.merged
      ? `Updated existing rule for ${app} (${delaySec}s glass).`
      : `Rule added (${delaySec}s break-glass).`,
    "ok"
  );
}

function tryOpenBlockedApp(app) {
  const hit = isAppBlocked(state.blockRules || [], app);
  if (!hit) {
    appendAudit(state, "block.try_open_allowed", app);
    persist();
    showToast(`${app || "App"} is not armed-blocked — allowed (simulation).`, "ok");
    return;
  }
  appendAudit(state, "block.try_open_blocked", `${app} → ${hit.id}`);
  startBreakGlass(hit.id);
  showToast(`${app} is blocked. Complete break-glass to unlock.`, "error", 4000);
}
function paintSetup(element) {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  setupViewModule.renderSetupPanel({
    element,
    state,
    tauri: isTauriShell(),
    standalone,
    canInstallPwa: !!deferredInstall,
    windowsDownloadUrl: WINDOWS_DOWNLOAD_URL,
    backupStale: backupIsStale(),
    undoCount: undoStack.length,
    intentionPaused: Date.now() < (state.ui.intentionSkipUntil || 0) || skipIntentionThisSession,
    onImport: onImportBackup,
  });
}

function renderSetup() {
  const element = $("#panel-setup");
  if (setupViewModule) {
    paintSetup(element);
    return;
  }
  element.setAttribute("aria-busy", "true");
  element.innerHTML = "<p class='muted'>Loading Setup…</p>";
  setupViewPromise ||= import("./setup-view.js");
  void setupViewPromise
    .then((module) => {
      setupViewModule = module;
      if (state.ui.tab === "setup") paintSetup(element);
    })
    .catch(() => renderDeferredLoadError(element, "Setup"));
}

function paintTutorial() {
  tutorialViewModule.renderTutorialContent({
    state,
    actions: {
      grant: grantAndComplete,
      goToTargets: () => {
        state.ui.tab = "targets";
        state.ui.tutorialOpen = false;
        persist();
      },
      complete: (id) => {
        completeChapter(id);
        persist();
      },
      saveCapacity: (weeklyHours, nightsPerWeek) => {
        if (!Number.isFinite(weeklyHours) || weeklyHours < 1 || weeklyHours > 168) {
          showToast("Weekly hours must be between 1 and 168.", "error");
          return;
        }
        if (!Number.isInteger(nightsPerWeek) || nightsPerWeek < 1 || nightsPerWeek > 7) {
          showToast("Nights/week must be a whole number from 1–7.", "error");
          return;
        }
        const softCheck = checkSoftCapSum(softCaps(), weeklyHours);
        if (!softCheck.ok) {
          showToast("Lower soft hours on targets before reducing weekly capacity.", "error");
          return;
        }
        state.user.weeklyCapacityHours = weeklyHours;
        state.user.nightsPerWeek = nightsPerWeek;
        completeChapter("capacity");
        persist();
      },
      skip: (id) => {
        state.tutorial.chapters[id] = "skipped";
        appendAudit(state, "tutorial.skip", id);
        persist();
      },
      enter: () => {
        state.ui.tutorialOpen = false;
        state.ui.tab = "today";
        persist();
        showToast(
          state.user.displayName
            ? `Protect the time that matters, ${state.user.displayName}.`
            : "You're ready. Set an intention and protect the time that matters.",
          "ok",
          4500
        );
      },
    },
  });
}

function renderTutorialModal() {
  const modal = $("#tutorial-modal");
  if (!modal) return;
  const show = state.ui.tutorialOpen;
  modal.classList.toggle("hidden", !show);
  scheduleModalAccessibilitySync();
  if (!show) return;
  if (tutorialViewModule) {
    paintTutorial();
    return;
  }
  tutorialViewPromise ||= import("./tutorial-view.js");
  void tutorialViewPromise
    .then((module) => {
      tutorialViewModule = module;
      if (state.ui.tutorialOpen) paintTutorial();
    })
    .catch(() => {
      $("#tutorial-title").textContent = "Tutorial unavailable";
      $("#tutorial-body").textContent = "AIly could not load this local screen. Reload to retry.";
      $("#tutorial-actions").innerHTML =
        '<button type="button" class="primary" data-action="apply-update">Reload AIly</button>';
    });
}
function renderIntentionModal() {
  const modal = $("#intention-modal");
  if (!modal) return;
  const show = !!pendingIntention;
  modal.classList.toggle("hidden", !show);
  scheduleModalAccessibilitySync();
  if (!show || !pendingIntention) return;

  const daily = dailySoftCapMinutes(state.user.weeklyCapacityHours, state.user.nightsPerWeek);
  const after = plannedMinutes() + pendingIntention.estimateMin;
  const ratio = daily > 0 ? after / daily : 0;
  const fillPct = Math.min(100, Math.round(ratio * 100));
  const target = state.targets.find((t) => t.id === pendingIntention.targetId);
  const intention = (state.ui.dailyIntention || "").trim();

  const preview = capacityPreview(pendingIntention.estimateMin);
  $("#intention-body").innerHTML = `You're about to put <strong>${pendingIntention.estimateMin}m</strong> toward
    <strong>${escapeHtml(pendingIntention.text)}</strong>
    ${target ? ` · target <strong>${escapeHtml(target.title)}</strong>` : ""}.`;
  let hint = `That would make ~${after|0}m of ~${daily|0}m day soft capacity (${fillPct}%). Do you really want to spend this time this way?`;
  if (intention) {
    const aligned =
      intention
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3)
        .some(
          (w) =>
            pendingIntention.text.toLowerCase().includes(w) ||
            (target?.title || "").toLowerCase().includes(w)
        );
    hint += aligned
      ? ` Aligns with today’s intention (“${intention.slice(0, 60)}”).`
      : ` Today’s intention is “${intention.slice(0, 60)}” — does this serve it?`;
  }
  if (!preview.ok) {
    hint += ` Warning: ${errorLabel(preview.error)}.`;
  }
  $("#intention-hint").textContent = hint;
  const fill = $("#intention-meter-fill");
  if (fill) {
    fill.style.width = `${fillPct}%`;
    fill.className = `capacity-meter-fill ${meterClass(ratio)}`;
  }
}

function shouldAskIntention(estimateMin) {
  if (skipIntentionThisSession) return false;
  if (Date.now() < (state.ui.intentionSkipUntil || 0)) return false;
  // Always ask for 30m+; short tasks stay friction-light.
  // Also ask once when day is already near capacity even for shorter adds.
  if (estimateMin >= 30) return true;
  const daily = dailySoftCapMinutes(state.user.weeklyCapacityHours, state.user.nightsPerWeek);
  const used = plannedMinutes();
  if (daily > 0 && used / daily >= 0.85 && estimateMin >= 15) return true;
  return false;
}

function previousDayLocalISO() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

function cloneYesterday() {
  const y = previousDayLocalISO();
  const today = todayISO();
  const yItems = (state.commitments || []).filter(
    (c) => c.planDate === y && c.status !== "dropped"
  );
  if (!yItems.length) {
    showToast("Nothing on yesterday’s plan to clone.", "error");
    return;
  }
  let n = 0;
  let skipped = 0;
  for (const c of yItems) {
    const active = state.targets.some((t) => t.id === c.targetId && t.status === "active");
    if (!active) {
      skipped += 1;
      continue;
    }
    const dup = findSameDayDuplicate(state.commitments || [], {
      planDate: today,
      text: c.text,
    });
    if (dup.duplicate) {
      skipped += 1;
      continue;
    }
    state.commitments.push({
      id: uid(),
      targetId: c.targetId,
      planDate: today,
      text: c.text,
      estimateMin: c.estimateMin,
      mustKeep: !!c.mustKeep,
      priority: Number.isFinite(c.priority) ? c.priority : 0,
      status: "pending",
    });
    n += 1;
  }
  if (!n) {
    showToast(
      skipped
        ? "Nothing new to clone (inactive targets or already on today)."
        : "Nothing on yesterday’s plan to clone.",
      "error",
      4500
    );
    return;
  }
  appendAudit(state, "plan.clone_yesterday", `${n} from ${y} skip:${skipped}`);
  persist();
  showToast(
    skipped
      ? `Cloned ${n}; skipped ${skipped}. Replan if over capacity.`
      : `Cloned ${n} item${n === 1 ? "" : "s"} from yesterday. Replan if over capacity.`,
    "ok",
    4500
  );
}

function runAllyPropose() {
  planToolsExpanded = true;
  const result = proposeDayPlan({
    targets: state.targets,
    weeklyCapacityHours: state.user.weeklyCapacityHours,
    nightsPerWeek: state.user.nightsPerWeek,
    softCaps: softCaps(),
    existingToday: todayCommitments(),
    intention: state.ui.dailyIntention || "",
    maxItems: 3,
  });
  allyProposal = {
    summary: result.summary,
    proposals: result.proposals || [],
  };
  appendAudit(
    state,
    "ally.propose",
    result.ok ? `${allyProposal.proposals.length} items` : result.error || "failed"
  );
  persist();
  if (!result.ok) {
    showToast(result.summary, "error", 4500);
  } else if (!allyProposal.proposals.length) {
    showToast(result.summary, "ok", 4500);
  } else {
    showToast("Proposal ready — accept only what you mean.", "ok");
  }
}

function acceptAllyProposal(index) {
  if (!allyProposal?.proposals?.[index]) return;
  const p = allyProposal.proposals[index];
  const payload = {
    text: p.text,
    targetId: p.targetId,
    estimateMin: p.estimateMin,
    mustKeep: !!p.mustKeep,
    fromPlan: true,
  };
  if (shouldAskIntention(payload.estimateMin)) {
    pendingIntention = payload;
    renderIntentionModal();
    return;
  }
  queueCommitment(payload);
  allyProposal.proposals.splice(index, 1);
  if (!allyProposal.proposals.length) allyProposal = null;
  render();
}

function acceptAllAllyProposals() {
  if (!allyProposal?.proposals?.length) return;
  const preview = acceptAllPreviewFromState(allyProposal.proposals);
  allyProposal = null;
  let n = 0;
  const addedIds = [];
  for (const p of preview.added) {
    const draft = {
      id: uid(),
      targetId: p.targetId,
      planDate: todayISO(),
      text: p.text,
      estimateMin: p.estimateMin,
      mustKeep: !!p.mustKeep,
      priority: 0,
      status: "pending",
    };
    state.commitments.push(draft);
    addedIds.push(draft.id);
    n += 1;
  }
  if (addedIds.length) {
    pushUndo({ type: "ally-accept", payload: addedIds.map((id) => ({ id })) });
  }
  const skipped = preview.skipped.length;
  appendAudit(state, "ally.accept_all", `${n} commitments${skipped ? ` skip:${skipped}` : ""}`);
  persist();
  if (!n) {
    showToast(
      skipped
        ? "Nothing added — capacity full, duplicates, or inactive targets."
        : "No proposals could be added.",
      "error",
      4500
    );
    return;
  }
  showToast(
    skipped
      ? `Added ${n}; skipped ${skipped} (capacity, dup, or inactive). Undo the plan change anytime. Consent is unchanged.`
      : `Added ${n} proposed commitment${n === 1 ? "" : "s"}. Undo the plan change anytime. Consent is unchanged.`,
    "ok",
    4500
  );
}

function capacityPreview(extraMin = 0) {
  const today = todayCommitments().map((c) => ({
    id: c.id,
    targetId: c.targetId,
    estimateMin: c.estimateMin,
    mustKeep: c.mustKeep,
  }));
  if (extraMin > 0) {
    today.push({
      id: "__preview__",
      targetId: state.targets[0]?.id || "preview",
      estimateMin: extraMin,
      mustKeep: false,
    });
  }
  return checkPlanAccept({
    weeklyCapacityHours: state.user.weeklyCapacityHours,
    nightsPerWeek: state.user.nightsPerWeek,
    softCaps: softCaps(),
    weekOther: [],
    today,
  });
}

function queueCommitment(payload) {
  const preview = capacityPreview(payload.estimateMin);
  const active = state.targets.some((t) => t.id === payload.targetId && t.status === "active");
  if (!active) {
    showToast("Pick an active target first.", "error");
    pendingIntention = null;
    renderIntentionModal();
    return;
  }
  const dup = findSameDayDuplicate(state.commitments || [], {
    planDate: todayISO(),
    text: payload.text,
  });
  if (dup.duplicate) {
    if (!confirm(`You already have “${dup.match.text}” today. Add another copy anyway?`)) {
      pendingIntention = null;
      renderIntentionModal();
      return;
    }
  }
  const addedId = uid();
  state.commitments.push({
    id: addedId,
    targetId: payload.targetId,
    planDate: todayISO(),
    text: payload.text,
    estimateMin: payload.estimateMin,
    mustKeep: !!payload.mustKeep,
    priority: 0,
    status: "pending",
  });
  if (payload.fromPlan) {
    pushUndo({ type: "ally-accept", payload: [{ id: addedId }] });
  }
  appendAudit(state, "commitment.add", payload.text);
  pendingIntention = null;
  // Reset the live form too, since persist renders and captures it again.
  commitmentDraft = null;
  if ($("#new-commit-text")) {
    $("#new-commit-text").value = "";
    $("#new-commit-min").value = $("#new-commit-min").defaultValue;
    $("#new-commit-target").selectedIndex = 0;
    $("#new-commit-keep").checked = false;
  }
  persist();
  if (!preview.ok) {
    showToast(
      payload.fromPlan
        ? `Added — but this overfills capacity (${errorLabel(preview.error)}). Undo the plan change anytime. Consent is unchanged.`
        : `Added — but this overfills capacity (${errorLabel(preview.error)}). Replan when ready.`,
      "error",
      5500
    );
  } else {
    showToast(
      payload.fromPlan
        ? "Proposal added. Undo the plan change anytime. Consent is unchanged."
        : "Commitment added — protect that time.",
      "ok"
    );
  }
}

function completeChapter(id) {
  state.tutorial.chapters[id] = "done";
  appendAudit(state, "tutorial.complete", id);
}

async function grantAndComplete(chapter) {
  if (chapter.grant === "usage") {
    await requestUsageGrant(chapter.id);
    return;
  }
  if (chapter.grant === "notifications") {
    const notificationStatus = await requestNotificationPermission();
    state.tutorial.permissions.notifications = notificationStatus === "granted";
    completeChapter(chapter.id);
    const auditTool = {
      granted: "permission.grant",
      denied: "permission.denied",
      default: "permission.dismissed",
      unavailable: "permission.unavailable",
      error: "permission.error",
    }[notificationStatus];
    appendAudit(state, auditTool || "permission.error", "notifications");
    persist();
    const message = {
      granted: "Notifications enabled.",
      denied: "Browser notifications are denied. Setup continues with in-app nudges.",
      default: "No notification choice was made. Setup continues; you can retry in Setup.",
      unavailable: "Notifications are unavailable here. Setup continues with in-app nudges.",
      error: "AIly could not confirm notification access. Notifications stay off; you can retry in Setup.",
    }[notificationStatus];
    showToast(message || "Notifications stay off; you can retry in Setup.", notificationStatus === "granted" ? "ok" : "error", 5000);
    return;
  }
  if (chapter.grant === "blockAdmin") state.tutorial.permissions.blockAdmin = true;
  completeChapter(chapter.id);
  appendAudit(state, "permission.grant", chapter.grant);
  persist();
  syncUsageTracker();
}

let backupImportGeneration = 0;
function onImportBackup(e) {
  const file = e.target?.files?.[0];
  if (!file) return;
  const generation = ++backupImportGeneration;
  e.target.value = "";
  const reader = new FileReader();
  reader.onload = () => {
    if (generation !== backupImportGeneration) return;
    const result = importState(String(reader.result || ""));
    if (!result.ok) {
      showToast(`Import failed: ${result.error}`, "error", 5000);
      e.target.value = "";
      return;
    }
    if (!confirm("Replace all local AIly data with this backup?")) {
      e.target.value = "";
      return;
    }
    usageTracker?.stop();
    usageTracker = null;
    if (pendingBreakGlass?.timer) window.clearInterval(pendingBreakGlass.timer);
    pendingBreakGlass = null;
    allyProposal = null;
    undoStack = [];
    helpOpen = false;
    state = result.state;
    const notificationReconciliation = reconcileNotificationPermission(
      state,
      currentNotificationPermission(),
    );
    if (notificationReconciliation.changed) {
      appendAudit(
        state,
        "permission.reconcile",
        `notifications:${notificationReconciliation.permission}`,
      );
    }
    pendingIntention = null;
    lastSave = null;
    appendAudit(state, "state.import", file.name || "backup");
    persistWithOutcome(
      notificationReconciliation.changed
        ? "Backup imported. Notifications stayed off because this browser has not granted them."
        : "Backup imported.",
      "Backup imported for this session only. Storage is blocked, so export a fresh backup before refresh.",
      6500
    );
    syncUsageTracker();
    e.target.value = "";
  };
  reader.onerror = () => {
    if (generation !== backupImportGeneration) return;
    showToast("Could not read backup file.", "error");
    e.target.value = "";
  };
  reader.readAsText(file);
}

async function downloadBackup() {
  const name = `aily-backup-${todayISO()}.json`;
  const text = exportState(state);
  const blob = new Blob([text], { type: "application/json" });
  // Prefer Web Share when available (Android PWA / mobile).
  try {
    if (navigator.share && navigator.canShare) {
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: "AIly backup",
          text: "Local AIly backup — keep private.",
        });
        state.ui.lastExportAt = new Date().toISOString();
        appendAudit(state, "state.export", `share:${name}`);
        persist();
        showToast("Backup shared.", "ok");
        return;
      }
    }
  } catch (err) {
    // User cancelled share — fall through to download unless AbortError only.
    if (err && err.name === "AbortError") {
      showToast("Share cancelled.", "ok");
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
  state.ui.lastExportAt = new Date().toISOString();
  appendAudit(state, "state.export", name);
  persist();
  showToast("Backup downloaded.", "ok");
}

async function initNativeShell() {
  try {
    await usageBackendReady;
    if (usesWindowsUsage) {
      await refreshPlatformUsage({ force: true });
    }
    // Capacitor injects globals only inside the Android/iOS shell — no CDN.
    const cap = window.Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    const StatusBar = cap.Plugins?.StatusBar;
    if (StatusBar) {
      if (typeof StatusBar.setBackgroundColor === "function") {
        await StatusBar.setBackgroundColor({ color: "#0e1116" });
      }
      if (typeof StatusBar.setStyle === "function") {
        await StatusBar.setStyle({ style: "DARK" });
      }
    }
    const App = cap.Plugins?.App;
    if (App?.addListener) {
      // Hardware back: close modals first, then navigate toward Today, then minimize.
      await App.addListener("backButton", ({ canGoBack }) => {
        if (activeReturnNudge) {
          dismissReturnNudge();
          return;
        }
        if (pendingBreakGlass) {
          cancelBreakGlass();
          return;
        }
        if (pendingIntention) {
          pendingIntention = null;
          renderIntentionModal();
          return;
        }
        if (state.ui.checkInOpen) {
          skipCheckIn();
          return;
        }
        if (state.ui.tutorialOpen) {
          state.ui.tutorialOpen = false;
          persist();
          return;
        }
        if (moreOpen) {
          closeMoreSheet();
          return;
        }
        if (state.ui.tab !== "today") {
          state.ui.tab = "today";
          persist();
          return;
        }
        if (canGoBack && cap.Plugins?.App?.minimizeApp) {
          cap.Plugins.App.minimizeApp();
        } else if (cap.Plugins?.App?.exitApp) {
          // Last resort on some devices — prefer minimize when available.
          cap.Plugins.App.minimizeApp?.() || cap.Plugins.App.exitApp();
        }
      });
      await App.addListener("appStateChange", ({ isActive }) => {
        if (!isActive) {
          lastHiddenAt = Date.now();
          usageTracker?.flush();
        } else if (lastHiddenAt) {
          const awayMin = (Date.now() - lastHiddenAt) / 60000;
          lastHiddenAt = 0;
          maybeReturnNudge(awayMin);
          usageTracker?.onVisibilityOrFocus();
          void refreshPlatformUsage({ force: true, fromSettings: true });
        }
      });
    }
    await refreshPlatformUsage({ force: true });
  } catch {
    // Web / missing plugin — ignore.
  }
}

function buildReturnNudgeCtx(awayMin) {
  const open = (state.commitments || []).filter(
    (c) => c.planDate === todayISO() && c.status === "pending"
  );
  return {
    awayMin,
    intention: state.ui.dailyIntention || "",
    focusActive: focusRemainingMin() > 0,
    openPending: open.length,
    plannedMin: open.reduce((a, c) => a + (Number.isFinite(c.estimateMin) ? c.estimateMin : 0), 0),
  };
}

function renderReturnNudgeModal() {
  const modal = $("#return-nudge-modal");
  if (!modal) return;
  const show = !!activeReturnNudge;
  modal.classList.toggle("hidden", !show);
  scheduleModalAccessibilitySync();
  if (!show) return;
  const title = $("#return-nudge-title");
  const body = $("#return-nudge-body");
  const yes = $("#return-nudge-yes");
  const no = $("#return-nudge-no");
  const next = $("#return-nudge-next");
  if (title) title.textContent = activeReturnNudge.question;
  if (body) body.textContent = activeReturnNudge.text;
  if (yes) yes.textContent = activeReturnNudge.stillYes;
  if (no) no.textContent = activeReturnNudge.stillNo;
  if (next) next.textContent = activeReturnNudge.chooseNext;
}

function dismissReturnNudge() {
  activeReturnNudge = null;
  renderReturnNudgeModal();
}

/** Ask the return question at most once per 2 minutes of session thrash. */
function maybeReturnNudge(awayMin) {
  const now = Date.now();
  if (now - lastReturnNudgeAt < 120_000) return;
  if (activeReturnNudge) return;
  if (state.ui.tutorialOpen || state.ui.checkInOpen || pendingIntention || pendingBreakGlass) return;
  const nudge = returnNudge(buildReturnNudgeCtx(awayMin));
  if (!nudge) return;
  lastReturnNudgeAt = now;
  activeReturnNudge = nudge;
  renderReturnNudgeModal();
}

function onCreateTarget(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const baseline = Number(fd.get("baseline"));
  const target = Number(fd.get("target"));
  if (!Number.isFinite(baseline) || !Number.isFinite(target)) {
    showToast("Baseline and target must be numbers.", "error");
    return;
  }
  if (baseline === target) {
    showToast("Baseline and target must differ.", "error");
    return;
  }
  const softRaw = fd.get("soft");
  let soft = softRaw === "" || softRaw == null ? null : Number(softRaw);
  if (soft != null && (!Number.isFinite(soft) || soft < 0)) {
    showToast("Soft hours must be empty or a non-negative number.", "error");
    return;
  }
  const title = String(fd.get("title") || "").trim();
  const metricName = String(fd.get("metric") || "").trim();
  const unit = String(fd.get("unit") || "").trim();
  if (!title || !metricName || !unit) {
    showToast("Title, metric, and unit are required.", "error");
    return;
  }
  if (soft != null && soft > 0) {
    const prospective = [
      ...softCaps(),
      { targetId: "new", hours: soft },
    ];
    const softCheck = checkSoftCapSum(prospective, state.user.weeklyCapacityHours);
    if (!softCheck.ok) {
      showToast(
        `Soft hours ${soft}h would push caps to ${softCheck.sum.toFixed(1)}h over weekly ${softCheck.weekly}h.`,
        "error",
        5500
      );
      return;
    }
  }
  const t = {
    id: uid(),
    title,
    status: "active",
    softCapacityHours: soft,
    metrics: [
      {
        name: metricName,
        unit,
        baseline,
        target,
        current: baseline,
        minMeaningfulDelta: Math.max(0.01, Math.abs(target - baseline) * 0.05),
      },
    ],
  };
  state.targets.push(t);
  const active = state.targets.filter((x) => x.status === "active");
  if (active.length >= 2) {
    const missing = active.filter((x) => x.softCapacityHours == null || x.softCapacityHours <= 0);
    if (missing.length) {
      const share = state.user.weeklyCapacityHours / active.length;
      for (const x of active) {
        if (x.softCapacityHours == null || x.softCapacityHours <= 0) {
          x.softCapacityHours = Math.round(share * 10) / 10;
        }
      }
      const after = checkSoftCapSum(softCaps(), state.user.weeklyCapacityHours);
      if (!after.ok) {
        const result = scaleSoftCapsToFit(softCaps(), state.user.weeklyCapacityHours);
        const byId = new Map(result.softCaps.map((cap) => [cap.targetId, cap.hours]));
        for (const x of active) {
          if (byId.has(x.id)) x.softCapacityHours = byId.get(x.id);
        }
        showToast("Soft hours auto-scaled to fit weekly capacity.", "ok", 4000);
      }
    }
  }
  if (state.tutorial.chapters.first_target !== "done") {
    completeChapter("first_target");
  }
  appendAudit(state, "target.create", t.title);
  persistWithOutcome(
    "Target created.",
    "Target created for this session only. Export a backup before refresh.",
    6500
  );
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function markdownLite(s) {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n\n/g, "<br><br>")
    .replace(/\n/g, "<br>");
}

// Events
function closeTodayMenu(returnFocus = false) {
  const menu = $("#today-more-menu");
  const trigger = $("#today-more-toggle");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  trigger?.setAttribute("aria-expanded", "false");
  if (returnFocus) trigger?.focus();
}

document.addEventListener("click", async (e) => {
  if (!e.target.closest("#today-more-toggle")) closeTodayMenu(Boolean(e.target.closest('#today-more-menu [role="menuitem"]')));
  if (!topVisibleModal()) {
    const trigger = e.target.closest("button, a[href], input, select, textarea, [tabindex]");
    const descriptor = focusDescriptor(trigger);
    if (descriptor) recentModalTrigger = { descriptor, at: performance.now() };
  }
  const openOverflow = e.target.closest(".commit-overflow");
  $$(".commit-overflow[open]").forEach((menu) => {
    if (menu !== openOverflow) menu.open = false;
  });
  if (e.target.id === "more-sheet") {
    closeMoreSheet();
    return;
  }
  const nav = e.target.closest("[data-nav]");
  if (nav && nav.dataset.nav) {
    state.ui.tab = nav.dataset.nav;
    moreOpen = false;
    persist();
    return;
  }
  const act = e.target.closest("[data-action]");
  if (!act) return;
  const action = act.dataset.action;
  const id = act.dataset.id;

  if (action === "open-more") {
    moreOpen = true;
    renderMoreSheet();
    return;
  }
  if (action === "close-more") {
    closeMoreSheet();
    return;
  }

  if (action === "goto-blocks") {
    state.ui.tab = "blocks";
    persist();
  }
  if (action === "open-checkin") {
    state.ui.checkInOpen = true;
    renderCheckInModal();
    // Focus intention field for speed
    requestAnimationFrame(() => $("#checkin-intention")?.focus());
  }
  if (action === "clear-intention") {
    if (!state.ui.dailyIntention && !state.ui.dailyNote) {
      showToast("No intention set.", "ok");
      return;
    }
    if (!confirm("Clear today’s intention and note?")) return;
    state.ui.dailyIntention = "";
    state.ui.dailyNote = "";
    appendAudit(state, "checkin.clear", "intention");
    persist();
    showToast("Intention cleared.", "ok");
  }
  if (action === "checkin-save") {
    saveCheckIn();
  }
  if (action === "checkin-skip") {
    skipCheckIn();
  }
  if (action === "end-focus") {
    focusActionGeneration += 1;
    state.ui.focusSessionEndsAt = 0;
    state.ui.focusPausedRemainingMs = 0;
    let disarmed = 0;
    for (const r of state.blockRules || []) {
      if (r.armed) {
        r.armed = false;
        disarmed += 1;
      }
    }
    appendAudit(state, "focus.end", disarmed ? `manual+disarm:${disarmed}` : "manual");
    persist();
    showToast(
      disarmed ? `Focus ended · disarmed ${disarmed} rule${disarmed === 1 ? "" : "s"}.` : "Focus session ended.",
      "ok"
    );
  }
  if (action === "pause-focus") {
    pauseFocusSession();
  }
  if (action === "resume-focus") {
    resumeFocusSession();
  }
  if (action === "notify-test") {
    const notificationReconciliation = reconcileLiveNotificationPermission({ announce: true });
    if (!notificationReconciliation.enabled) return;
    try {
      if (typeof Notification === "undefined") {
        showToast("Notifications not available here.", "error");
        return;
      }
      if (Notification.permission === "default") {
        Notification.requestPermission().then((result) => {
          if (result === "granted") {
            showToast("Notifications allowed — try again.", "ok");
          } else {
            showToast("Still blocked — AIly keeps using in-app toasts.", "ok", 4000);
          }
        });
        return;
      }
      if (Notification.permission !== "granted") {
        showToast("Allow notifications in the tutorial / browser first.", "error");
        return;
      }
      new Notification("AIly", {
        body: state.ui.dailyIntention
          ? `Intention: ${state.ui.dailyIntention.slice(0, 80)}`
          : "Gentle check-in — is this what you want to be doing?",
        icon: "icons/icon-192.png",
        tag: "aily-checkin",
      });
      appendAudit(state, "notify.test", "ok");
      persist();
    } catch {
      showToast("Could not show a notification.", "error");
    }
  }
  if (action === "grant-notifications") {
    const notificationChapter = CHAPTERS.find((chapter) => chapter.grant === "notifications");
    if (notificationChapter) await grantAndComplete(notificationChapter);
  }
  if (action === "open-tutorial") {
    state.ui.tutorialOpen = true;
    persist();
  }
  if (action === "close-tutorial") {
    state.ui.tutorialOpen = false;
    persist();
  }
  if (action === "close-help") {
    helpOpen = false;
    renderHelpModal();
  }
  if (action === "open-help") {
    helpOpen = true;
    renderHelpModal();
  }
  if (action === "goto-review") {
    state.ui.tab = "review";
    persist();
  }
  if (action === "goto-targets") {
    state.ui.tab = "targets";
    persist();
  }
  if (action === "ally-propose") {
    runAllyPropose();
  }
  if (action === "clone-yesterday") {
    cloneYesterday();
  }
  if (action === "hide-done-today") {
    const d = todayISO();
    const done = (state.commitments || []).filter((c) => c.planDate === d && c.status === "done");
    if (!done.length) return;
    if (
      !confirm(
        `Remove ${done.length} completed item${done.length === 1 ? "" : "s"} from today’s list? History still has audit entries.`
      )
    ) {
      return;
    }
    pushUndo({
      type: "hide-done",
      payload: done.map((c) => ({ id: c.id, prevStatus: c.status })),
    });
    for (const c of done) c.status = "dropped";
    appendAudit(state, "plan.hide_done", `${done.length}`);
    persist();
    showToast("Completed items removed. Press Z to undo.", "ok");
  }
  if (action === "ally-clear") {
    allyProposal = null;
    render();
  }
  if (action === "ally-accept-one") {
    const idx = Number(act.dataset.index);
    acceptAllyProposal(idx);
  }
  if (action === "ally-accept-all") {
    acceptAllAllyProposals();
  }
  if (action === "quick-commit") {
    const text = act.dataset.text || "";
    let estimateMin = Number(act.dataset.min) || 30;
    estimateMin = snapEstimateMin(estimateMin);
    const targetId = $("#new-commit-target")?.value || state.targets.find((t) => t.status === "active")?.id;
    if (!targetId) {
      showToast("Create a target first.", "error");
      state.ui.tab = "targets";
      persist();
      return;
    }
    if ($("#new-commit-text")) $("#new-commit-text").value = text;
    if ($("#new-commit-min")) $("#new-commit-min").value = String(estimateMin);
    const payload = { text, targetId, estimateMin, mustKeep: false };
    if (shouldAskIntention(estimateMin)) {
      pendingIntention = payload;
      renderIntentionModal();
      return;
    }
    queueCommitment(payload);
  }
  if (action === "add-commit") {
    if (!state.targets.some((t) => t.status === "active")) {
      showToast("Create an active target first.", "error");
      state.ui.tab = "targets";
      persist();
      return;
    }
    const text = $("#new-commit-text")?.value?.trim();
    const targetId = $("#new-commit-target")?.value;
    let estimateMin = Number($("#new-commit-min")?.value);
    const mustKeep = $("#new-commit-keep")?.checked;
    if (!text || !targetId) {
      showToast("Add a commitment and pick a target.", "error");
      return;
    }
    if (!Number.isFinite(estimateMin) || estimateMin < 15) {
      showToast("Estimate must be at least 15 minutes.", "error");
      return;
    }
    estimateMin = snapEstimateMin(estimateMin);
    if ($("#new-commit-min")) $("#new-commit-min").value = String(estimateMin);
    if (
      isMorningLocal() &&
      isReady(state) &&
      !state.ui.dailyIntention &&
      state.ui.lastCheckInDate !== todayISO()
    ) {
      showToast("Tip: set a morning intention first — or continue adding.", "ok", 3500);
    }
    const payload = { text, targetId, estimateMin, mustKeep: !!mustKeep };
    if (shouldAskIntention(estimateMin)) {
      pendingIntention = payload;
      renderIntentionModal();
      return;
    }
    queueCommitment(payload);
  }
  if (action === "intention-confirm") {
    if (pendingIntention) queueCommitment(pendingIntention);
  }
  if (action === "intention-cancel") {
    pendingIntention = null;
    renderIntentionModal();
  }
  if (action === "intention-skip-session") {
    skipIntentionThisSession = true;
    state.ui.intentionSkipUntil = Date.now() + 4 * 60 * 60 * 1000;
    if (pendingIntention) queueCommitment(pendingIntention);
    else {
      persist();
      showToast("Intention checks paused for a few hours.", "ok");
    }
  }
  if (action === "resume-intention-checks") {
    skipIntentionThisSession = false;
    state.ui.intentionSkipUntil = 0;
    appendAudit(state, "intention.resume", "ok");
    persist();
    showToast("Intention checks resumed.", "ok");
  }
  if (action === "done-commit") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    pushUndo({ type: "drop-commit", payload: { id: c.id, prevStatus: c.status } });
    c.status = "done";
    appendAudit(state, "commitment.done", c.text);
    persist();
    showToast("Marked done. Z undoes. Review can still log metric impact.", "ok");
  }
  if (action === "edit-commit") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status === "done") return;
    const text = prompt("Commitment text", c.text);
    if (text == null) return;
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) {
      showToast("Text cannot be empty.", "error");
      return;
    }
    const minsRaw = prompt("Estimate minutes", String(c.estimateMin));
    if (minsRaw == null) return;
    let mins = Number(minsRaw);
    if (!Number.isFinite(mins) || mins < 15) {
      showToast("Estimate must be at least 15 minutes.", "error");
      return;
    }
    mins = snapEstimateMin(mins);
    const activeTargets = state.targets.filter((t) => t.status === "active");
    if (activeTargets.length) {
      const labels = activeTargets.map((t, i) => `${i + 1}. ${t.title}`).join("\n");
      const pick = prompt(
        `Target number (Enter keeps current):\n${labels}`,
        String(Math.max(1, activeTargets.findIndex((t) => t.id === c.targetId) + 1))
      );
      if (pick != null && String(pick).trim() !== "") {
        const idx = Number(pick) - 1;
        if (Number.isFinite(idx) && activeTargets[idx]) {
          c.targetId = activeTargets[idx].id;
        }
      }
    }
    c.text = trimmed;
    c.estimateMin = Math.round(mins);
    appendAudit(state, "commitment.edit", c.id);
    persist();
    showToast("Commitment updated.", "ok");
  }
  if (action === "toggle-must-keep") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status === "done") return;
    c.mustKeep = !c.mustKeep;
    appendAudit(state, "commitment.must_keep", `${c.id}:${c.mustKeep}`);
    persist();
    showToast(c.mustKeep ? "Protected as must-keep." : "Must-keep cleared.", "ok");
  }
  if (action === "prio-up") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    // Higher priority number = sacrificed first in replan (lower importance).
    c.priority = (Number.isFinite(c.priority) ? c.priority : 0) + 1;
    appendAudit(state, "commitment.priority", `${c.id}→${c.priority}`);
    persist();
  }
  if (action === "prio-down") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    c.priority = Math.max(0, (Number.isFinite(c.priority) ? c.priority : 0) - 1);
    appendAudit(state, "commitment.priority", `${c.id}→${c.priority}`);
    persist();
  }
  if (action === "drop-commit") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    if (c.mustKeep && !confirm(`“${c.text}” is must-keep. Drop it anyway?`)) return;
    pushUndo({ type: "drop-commit", payload: { id: c.id, prevStatus: c.status } });
    c.status = "dropped";
    appendAudit(state, "commitment.drop", c.text);
    persist();
    showToast("Dropped. Press Z to undo.", "ok");
  }
  if (action === "undo") {
    undoLast();
  }
  if (action === "discard-invalid-commitments") {
    const count = state.recovery?.invalidCommitments?.length || 0;
    if (!count) return;
    if (!confirm(`Remove ${count} quarantined saved commitment${count === 1 ? "" : "s"}?`)) {
      return;
    }
    discardInvalidCommitments(state);
    appendAudit(state, "state.recovery_discard", `${count} invalid commitment(s)`);
    persistWithOutcome(
      "Quarantined items removed.",
      "Quarantined items removed for this session only. They will return on refresh unless storage is unblocked.",
      7000
    );
  }
  if (action === "replan") {
    const pending = todayCommitments().filter((c) => c.status === "pending");
    const today = pending.map((c) => ({
      id: c.id,
      targetId: c.targetId,
      estimateMin: c.estimateMin,
      mustKeep: c.mustKeep,
      priority: c.priority || 0,
    }));
    if (!today.length) {
      showToast("Nothing pending to replan.", "ok");
      return;
    }
    const preview = replanToday({
      weeklyCapacityHours: state.user.weeklyCapacityHours,
      nightsPerWeek: state.user.nightsPerWeek,
      softCaps: softCaps(),
      weekOther: [],
      today,
    });
    const explained = explainReplanChange({
      weeklyCapacityHours: state.user.weeklyCapacityHours,
      nightsPerWeek: state.user.nightsPerWeek,
      pending: today,
      preview,
      targets: state.targets,
    });
    const msg = `${explained.text} Replan will keep ${preview.keep.length}, drop ${preview.drop.length}, shrink ${preview.shrink.length}. Apply?`;
    if (!confirm(msg)) return;
    const undoPayload = [];
    for (const d of preview.drop) {
      const c = state.commitments.find((x) => x.id === d);
      if (c) {
        undoPayload.push({
          id: c.id,
          prevStatus: c.status,
          prevEstimate: c.estimateMin,
        });
        c.status = "dropped";
      }
    }
    for (const s of preview.shrink) {
      const c = state.commitments.find((x) => x.id === s.id);
      if (c) {
        undoPayload.push({
          id: c.id,
          prevStatus: c.status,
          prevEstimate: c.estimateMin,
        });
        c.estimateMin = s.newEstimateMin;
      }
    }
    if (undoPayload.length) {
      pushUndo({ type: "replan", payload: undoPayload });
    }
    appendAudit(state, "plan.replan", preview.reasons.join("; "));
    showToast(
      `Replan: kept ${preview.keep.length}, dropped ${preview.drop.length}, shrunk ${preview.shrink.length}. Z undoes.`,
      "ok",
      4500
    );
    persist();
  }
  if (action === "bump-metric") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0]) return;
    if (t.status !== "active") {
      showToast("Reactivate the target before logging progress.", "error");
      return;
    }
    const m = t.metrics[0];
    const stepped = stepMetricTowardTarget(m);
    if (!stepped.moved) {
      showToast("Already at target — consider marking complete.", "ok");
      return;
    }
    m.current = stepped.next;
    appendAudit(state, "metric.bump", t.title);
    persist();
    const pct = metricProgressPct(m);
    showToast(
      stepped.complete
        ? `Progress logged · target reached (~${pct}%).`
        : `Progress logged · ~${pct}% of journey.`,
      "ok"
    );
  }
  if (action === "nudge-metric-back") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0]) return;
    if (t.status !== "active") {
      showToast("Reactivate the target before adjusting progress.", "error");
      return;
    }
    const m = t.metrics[0];
    const stepped = stepMetricAwayFromTarget(m);
    if (!stepped.moved) {
      showToast("Already at baseline — nothing to reverse.", "ok");
      return;
    }
    m.current = stepped.next;
    appendAudit(state, "metric.nudge_back", t.title);
    persist();
    showToast(`Progress reversed · ~${metricProgressPct(m)}% of journey.`, "ok");
  }
  if (action === "snap-metric-goal") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0] || t.status !== "active") return;
    const m = t.metrics[0];
    const snapped = snapMetricToTarget(m);
    if (!snapped.moved) {
      showToast("Already at goal — consider marking the target complete.", "ok");
      return;
    }
    if (
      !confirm(
        `Set ${m.name} from ${m.current} to goal ${m.target} ${m.unit || ""}? Use when evidence already landed.`
      )
    ) {
      return;
    }
    m.current = snapped.next;
    appendAudit(state, "metric.snap_goal", `${t.title}:${m.current}`);
    persist();
    showToast(`Snapped to goal · ~${metricProgressPct(m)}%.`, "ok");
  }
  if (action === "reopen-commit") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status === "pending") return;
    const prev = c.status;
    c.status = "pending";
    const today = todayCommitments().map((x) => ({
      id: x.id,
      targetId: x.targetId,
      estimateMin: x.estimateMin,
      mustKeep: !!x.mustKeep,
    }));
    const check = checkPlanAccept({
      weeklyCapacityHours: state.user.weeklyCapacityHours,
      nightsPerWeek: state.user.nightsPerWeek,
      softCaps: softCaps(),
      weekOther: [],
      today,
    });
    if (!check.ok) {
      c.status = prev;
      showToast(`Cannot reopen — ${errorLabel(check.error)}`, "error", 5000);
      return;
    }
    appendAudit(state, "commitment.reopen", c.text);
    persist();
    showToast("Reopened as pending.", "ok");
  }
  if (action === "scale-soft-caps") {
    const caps = softCaps();
    const result = scaleSoftCapsToFit(caps, state.user.weeklyCapacityHours);
    if (!result.scaled) {
      showToast(
        result.error === "invalid_weekly"
          ? "Set a valid weekly capacity first."
          : "Soft caps already fit weekly capacity.",
        result.error ? "error" : "ok"
      );
      return;
    }
    if (!confirm(
      `Scale soft hours by ~${Math.round(result.scale * 100)}% so they fit ${result.weekly}h/week?`
    )) {
      return;
    }
    const byId = new Map(result.softCaps.map((s) => [s.targetId, s.hours]));
    for (const t of state.targets) {
      if (byId.has(t.id)) t.softCapacityHours = byId.get(t.id);
    }
    appendAudit(state, "target.soft_scale", `scale:${result.scale.toFixed(3)}`);
    persist();
    showToast(
      `Soft caps scaled to ~${result.sum.toFixed(1)}h of ${result.weekly}h weekly.`,
      "ok",
      4500
    );
  }
  if (action === "share-soft-evenly") {
    const active = state.targets.filter((t) => t.status === "active");
    if (active.length < 1) {
      showToast("No active targets to share soft hours across.", "error");
      return;
    }
    const weekly = state.user.weeklyCapacityHours;
    if (!Number.isFinite(weekly) || weekly <= 0) {
      showToast("Set a positive weekly capacity first.", "error");
      return;
    }
    const share = Math.round((weekly / active.length) * 10) / 10;
    if (
      !confirm(
        `Set each of ${active.length} active target${active.length === 1 ? "" : "s"} to ~${share}h soft/week (even split of ${weekly}h)?`
      )
    ) {
      return;
    }
    for (const t of active) t.softCapacityHours = share;
    const after = checkSoftCapSum(softCaps(), weekly);
    if (!after.ok) {
      const scaled = scaleSoftCapsToFit(softCaps(), weekly);
      const byId = new Map(scaled.softCaps.map((s) => [s.targetId, s.hours]));
      for (const t of active) {
        if (byId.has(t.id)) t.softCapacityHours = byId.get(t.id);
      }
    }
    appendAudit(state, "target.soft_share", `${active.length}@${share}`);
    persist();
    showToast(`Soft hours shared evenly (~${share}h each).`, "ok", 4000);
  }
  if (action === "toggle-hide-completed") {
    state.ui.hideCompletedTargets = !(state.ui.hideCompletedTargets !== false);
    persist();
  }
  if (action === "copy-one-tomorrow") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status !== "pending") return;
    const tomorrow = nextDayISO(todayISO());
    const dup = findSameDayDuplicate(state.commitments || [], {
      planDate: tomorrow,
      text: c.text,
    });
    if (dup.duplicate) {
      showToast("Already on tomorrow’s plan.", "ok");
      return;
    }
    state.commitments.push({
      id: uid(),
      targetId: c.targetId,
      planDate: tomorrow,
      text: c.text,
      estimateMin: c.estimateMin,
      mustKeep: !!c.mustKeep,
      priority: Number.isFinite(c.priority) ? c.priority : 0,
      status: "pending",
    });
    appendAudit(state, "plan.copy_one_tomorrow", `${c.text.slice(0, 40)}→${tomorrow}`);
    persist();
    showToast(`Copied to ${tomorrow}.`, "ok");
  }
  if (action === "defer-pending-tomorrow") {
    const d = todayISO();
    const pending = (state.commitments || []).filter(
      (c) => c.planDate === d && c.status === "pending"
    );
    if (!pending.length) {
      showToast("No open items to move.", "ok");
      return;
    }
    if (
      !confirm(
        `Move ${pending.length} open item${pending.length === 1 ? "" : "s"} to tomorrow? (Capacity re-checked then.)`
      )
    ) {
      return;
    }
    const tomorrow = nextDayISO(d);
    pushUndo({
      type: "defer-tomorrow",
      payload: pending.map((c) => ({ id: c.id, prevDate: c.planDate })),
    });
    for (const c of pending) c.planDate = tomorrow;
    appendAudit(state, "plan.defer_tomorrow", `${pending.length}→${tomorrow}`);
    persist();
    showToast(
      `Moved ${pending.length} open item${pending.length === 1 ? "" : "s"} to ${tomorrow}.`,
      "ok",
      4000
    );
  }
  if (action === "defer-one-tomorrow") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status !== "pending") return;
    const tomorrow = nextDayISO(todayISO());
    pushUndo({
      type: "defer-tomorrow",
      payload: [{ id: c.id, prevDate: c.planDate }],
    });
    c.planDate = tomorrow;
    appendAudit(state, "plan.defer_one", `${c.text.slice(0, 40)}→${tomorrow}`);
    persist();
    showToast(`Moved to ${tomorrow}.`, "ok");
  }
  if (action === "estimate-plus" || action === "estimate-minus") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c || c.status === "done" || c.status === "dropped") return;
    const prev = c.estimateMin;
    const next =
      action === "estimate-plus"
        ? snapEstimateMin((Number.isFinite(prev) ? prev : 30) + 15)
        : Math.max(15, snapEstimateMin((Number.isFinite(prev) ? prev : 30) - 15));
    if (next === prev) {
      showToast(action === "estimate-minus" ? "Already at 15m floor." : "Estimate unchanged.", "ok");
      return;
    }
    c.estimateMin = next;
    const today = todayCommitments().map((x) => ({
      id: x.id,
      targetId: x.targetId,
      estimateMin: x.estimateMin,
      mustKeep: !!x.mustKeep,
    }));
    const check = checkPlanAccept({
      weeklyCapacityHours: state.user.weeklyCapacityHours,
      nightsPerWeek: state.user.nightsPerWeek,
      softCaps: softCaps(),
      weekOther: [],
      today,
    });
    if (!check.ok) {
      c.estimateMin = prev;
      showToast(`Cannot resize — ${errorLabel(check.error)}`, "error", 4500);
      return;
    }
    appendAudit(state, "commitment.estimate", `${c.text.slice(0, 40)}:${prev}→${next}`);
    persist();
    showToast(`Estimate ${next}m.`, "ok");
  }
  if (action === "today-log-metric") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0] || t.status !== "active") return;
    const m = t.metrics[0];
    const raw = $("#today-metric-value")?.value;
    const val = Number(raw);
    if (!raw?.trim() || !Number.isFinite(val)) {
      showToast("Enter a number to check in.", "error");
      return;
    }
    m.current = val;
    appendAudit(state, "metric.set", `today:${t.title}:${val}`);
    persist();
    showToast(`Logged ${m.name} ${val}. · ~${metricProgressPct(m)}%`, "ok");
    return;
  }
  if (action === "set-metric") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0] || t.status !== "active") return;
    const m = t.metrics[0];
    const raw = prompt(`Set current ${m.name} (${m.unit})`, String(m.current));
    if (raw == null) return;
    const val = Number(raw);
    if (!raw.trim() || !Number.isFinite(val)) {
      showToast("Enter a number.", "error");
      return;
    }
    m.current = val;
    appendAudit(state, "metric.set", `${t.title}:${val}`);
    persist();
    showToast(`Set ${m.name} to ${val}. · ~${metricProgressPct(m)}%`, "ok");
  }
  if (action === "edit-step") {
    const t = state.targets.find((x) => x.id === id);
    if (!t?.metrics?.[0] || t.status !== "active") return;
    const m = t.metrics[0];
    const cur =
      Number.isFinite(m.minMeaningfulDelta) && m.minMeaningfulDelta > 0
        ? m.minMeaningfulDelta
        : 1;
    const raw = prompt(
      `Progress step size for ${m.name} (${m.unit}) — used by +progress and Review done+metric`,
      String(cur)
    );
    if (raw == null) return;
    const val = Number(raw);
    if (!Number.isFinite(val) || val <= 0) {
      showToast("Step must be a positive number.", "error");
      return;
    }
    m.minMeaningfulDelta = val;
    appendAudit(state, "metric.step", `${t.title}:${val}`);
    persist();
    showToast(`Step size set to ${val} ${m.unit || ""}.`.trim(), "ok");
  }
  if (action === "pause-target") {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    const pending = todayPendingMinForTarget(t.id);
    if (pending > 0) {
      if (
        !confirm(
          `“${t.title}” still has ${pending}m pending today. Pause anyway? (Items stay; new plans skip this target.)`
        )
      ) {
        return;
      }
    }
    t.status = "paused";
    appendAudit(state, "target.pause", t.title);
    persist();
    showToast("Target paused — it won’t appear in new plans.", "ok");
  }
  if (action === "complete-target") {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    if (!confirm(`Mark “${t.title}” complete?`)) return;
    t.status = "completed";
    const pending = (state.commitments || []).filter(
      (c) => c.targetId === t.id && c.planDate === todayISO() && c.status === "pending"
    );
    if (pending.length) {
      if (
        confirm(
          `Drop ${pending.length} pending Today item${pending.length === 1 ? "" : "s"} for this target?`
        )
      ) {
        pushUndo({
          type: "hide-done",
          payload: pending.map((c) => ({ id: c.id, prevStatus: c.status })),
        });
        for (const c of pending) c.status = "dropped";
        appendAudit(state, "target.complete_drop", `${t.title}:${pending.length}`);
      }
    }
    appendAudit(state, "target.complete", t.title);
    persist();
    showToast("Target completed. Nice journey.", "ok");
  }
  if (action === "activate-target") {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    t.status = "active";
    appendAudit(state, "target.activate", t.title);
    persist();
    showToast("Target active again.", "ok");
  }
  if (action === "duplicate-target") {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    const baseTitle = String(t.title || "Target").slice(0, 100);
    const title = `${baseTitle} (copy)`.slice(0, 120);
    const metrics = (Array.isArray(t.metrics) ? t.metrics : []).map((m) => ({
      ...m,
      current: Number.isFinite(m?.baseline) ? m.baseline : m?.current,
    }));
    if (!metrics.length) {
      showToast("Target has no metric to copy.", "error");
      return;
    }
    const copy = {
      id: uid(),
      title,
      status: "active",
      softCapacityHours:
        t.softCapacityHours != null && Number.isFinite(t.softCapacityHours)
          ? t.softCapacityHours
          : null,
      metrics,
    };
    // Soft-cap sum may fail after duplicate — clear soft on copy if so
    state.targets.push(copy);
    if (copy.softCapacityHours != null) {
      const check = checkSoftCapSum(softCaps(), state.user.weeklyCapacityHours);
      if (!check.ok) {
        copy.softCapacityHours = null;
        showToast("Duplicated without soft hours (would oversubscribe week).", "ok", 4500);
      }
    }
    appendAudit(state, "target.duplicate", `${t.title}→${title}`);
    persist();
    showToast(`Duplicated “${title}” (metric at baseline).`, "ok", 4000);
  }
  if (action === "rename-target") {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    const next = prompt("Rename target", t.title);
    if (next == null) return;
    const title = next.trim().slice(0, 120);
    if (!title) {
      showToast("Title cannot be empty.", "error");
      return;
    }
    const prev = t.title;
    t.title = title;
    appendAudit(state, "target.rename", `${prev}→${title}`);
    persist();
    showToast("Target renamed.", "ok");
  }
  if (action === "edit-soft") {
    const t = state.targets.find((x) => x.id === id);
    if (!t || t.status !== "active") return;
    const raw = prompt(
      "Soft hours/week (empty to clear)",
      t.softCapacityHours != null ? String(t.softCapacityHours) : ""
    );
    if (raw == null) return;
    if (String(raw).trim() === "") {
      t.softCapacityHours = null;
      appendAudit(state, "target.soft", `${t.title}:clear`);
      persist();
      showToast("Soft hours cleared.", "ok");
      return;
    }
    const hours = Number(raw);
    if (!Number.isFinite(hours) || hours < 0 || hours > 168) {
      showToast("Soft hours must be 0–168.", "error");
      return;
    }
    const prev = t.softCapacityHours;
    t.softCapacityHours = Math.round(hours * 10) / 10;
    const check = checkSoftCapSum(softCaps(), state.user.weeklyCapacityHours);
    if (!check.ok) {
      t.softCapacityHours = prev;
      showToast(
        `Soft caps would sum to ${check.sum.toFixed(1)}h over weekly ${check.weekly}h. Adjust other targets first.`,
        "error",
        5500
      );
      return;
    }
    appendAudit(state, "target.soft", `${t.title}:${t.softCapacityHours}`);
    persist();
    showToast(`Soft hours set to ${t.softCapacityHours}h/week.`, "ok");
  }
  if (action === "review-done") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    pushUndo({ type: "drop-commit", payload: { id: c.id, prevStatus: c.status } });
    c.status = "done";
    c.metricDelta = true;
    const t = state.targets.find((x) => x.id === c.targetId);
    if (t?.metrics?.[0] && t.status === "active") {
      const stepped = stepMetricTowardTarget(t.metrics[0]);
      if (stepped.moved) t.metrics[0].current = stepped.next;
    }
    appendAudit(state, "review.metric_path", c.text);
    persist();
    showToast("Done + metric. Z undoes status (not metric).", "ok");
  }
  if (action === "review-noimpact") {
    const c = state.commitments.find((x) => x.id === id);
    if (!c) return;
    c.status = "done";
    c.noImpactReason = "priority_shift";
    appendAudit(state, "review.no_impact", c.text);
    persist();
  }
  if (action === "review-all-noimpact") {
    const d = todayISO();
    const open = (state.commitments || []).filter((c) => c.planDate === d && c.status === "pending");
    if (!open.length) return;
    if (!confirm(`Close ${open.length} remaining item${open.length === 1 ? "" : "s"} as no-impact?`)) {
      return;
    }
    pushUndo({
      type: "hide-done",
      payload: open.map((c) => ({ id: c.id, prevStatus: c.status })),
    });
    for (const c of open) {
      c.status = "done";
      c.noImpactReason = "bulk_close";
    }
    appendAudit(state, "review.bulk_no_impact", `${open.length}`);
    persist();
    showToast(`Closed ${open.length} as no-impact. Z undoes.`, "ok");
  }
  if (action === "review-all-done-metric") {
    const d = todayISO();
    const open = (state.commitments || []).filter((c) => c.planDate === d && c.status === "pending");
    if (!open.length) return;
    if (
      !confirm(
        `Mark ${open.length} remaining item${open.length === 1 ? "" : "s"} done + metric bump each?`
      )
    ) {
      return;
    }
    pushUndo({
      type: "hide-done",
      payload: open.map((c) => ({ id: c.id, prevStatus: c.status })),
    });
    for (const c of open) {
      c.status = "done";
      c.metricDelta = true;
      const t = state.targets.find((x) => x.id === c.targetId);
      if (t?.metrics?.[0] && t.status === "active") {
        const stepped = stepMetricTowardTarget(t.metrics[0]);
        if (stepped.moved) t.metrics[0].current = stepped.next;
      }
    }
    appendAudit(state, "review.bulk_metric", `${open.length}`);
    persist();
    showToast(`Closed ${open.length} with metrics. Z undoes status only.`, "ok", 4500);
  }
  if (action === "remove-usage-sample") {
    const index = Number(act.dataset.index);
    const result = removeUsageSampleAt(state.usageSamples || [], index);
    if (!result.removed) {
      showToast("Sample not found.", "error");
      return;
    }
    state.usageSamples = result.samples;
    appendAudit(state, "usage.remove", `${index}`);
    persist();
    showToast("Usage sample removed.", "ok");
  }
  if (action === "export-week-summary") {
    const week = weekJourneyStats(state);
    const days = weekDayBreakdown(state);
    const text = formatWeekHonestyText({
      dayISO: todayISO(),
      version: SITE_VERSION.id,
      intention: state.ui.dailyIntention,
      note: state.ui.dailyNote,
      todayPlannedMin: plannedMinutes(),
      ...usageHonestyFields(usageReading()),
      week,
      days: days.days,
      reflection: weekReflection(week),
    });
    const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `aily-week-${week.start}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    appendAudit(state, "state.export_week", week.start);
    persist();
    showToast("Week honesty exported.", "ok");
  }
  if (action === "grant-usage") {
    void requestUsageGrant("attention");
  }
  if (action === "refresh-platform-usage") {
    void refreshPlatformUsage({ force: true });
  }
  if (action === "flush-usage") {
    if (!usageTracker?.isRunning?.()) {
      showToast("Usage tracker is not running.", "error");
      return;
    }
    const mins = usageTracker.flush();
    if (mins > 0) showToast(`Flushed ${mins}m of AIly attention.`, "ok");
    else showToast("Less than a minute buffered — nothing to flush yet.", "ok");
    if (state.ui.tab === "usage") renderUsage();
  }
  if (action === "clear-usage") {
    const n = (state.usageSamples || []).length;
    if (!n) return;
    if (!confirm(`Clear ${n} usage sample${n === 1 ? "" : "s"} from this device?`)) return;
    state.usageSamples = [];
    appendAudit(state, "usage.clear", `${n}`);
    persist();
    showToast("Usage samples cleared.", "ok");
  }
  if (action === "clear-usage-today") {
    const day = todayISO();
    const before = (state.usageSamples || []).length;
    state.usageSamples = (state.usageSamples || []).filter(
      (u) => !(typeof u.ts === "string" && u.ts.startsWith(day))
    );
    const removed = before - state.usageSamples.length;
    if (!removed) {
      showToast("No samples for today.", "ok");
      return;
    }
    appendAudit(state, "usage.clear_today", `${removed}`);
    persist();
    showToast(`Cleared ${removed} sample${removed === 1 ? "" : "s"} from today.`, "ok");
  }
  if (action === "toggle-arm") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r) return;
    if (!r.armed) {
      if (!canArmBlocks(state)) {
        showToast("Complete Attention map + Ally admin first.", "error");
        return;
      }
      if (!(r.appKeys || []).length) {
        showToast("Rule has no app keys.", "error");
        return;
      }
      r.armed = true;
      appendAudit(state, "block.arm", r.appKeys.join(","));
      persist();
      showToast(`Armed ${r.appKeys.join(", ")}.`, "ok");
    } else {
      r.armed = false;
      appendAudit(state, "block.disarm", r.appKeys.join(","));
      persist();
      showToast(`Disarmed ${r.appKeys.join(", ")}.`, "ok");
    }
  }
  if (action === "toggle-block-mode") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r) return;
    const wasHard = r.mode === "hard_block";
    r.mode = wasHard ? "soft_delay" : "hard_block";
    appendAudit(state, "block.mode", `${(r.appKeys || []).join(",")}:${r.mode}`);
    persist();
    showToast(
      wasHard
        ? "Switched to soft delay (break-glass path)."
        : "Switched to hard block (still break-glass dogfood).",
      "ok",
      4000
    );
  }
  if (action === "break-glass") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r?.armed) return;
    startBreakGlass(r.id);
  }
  if (action === "delete-rule") {
    const before = (state.blockRules || []).length;
    const doomed = (state.blockRules || []).find((r) => r.id === id);
    state.blockRules = (state.blockRules || []).filter((r) => r.id !== id);
    if (state.blockRules.length < before) {
      appendAudit(state, "block.rule_delete", doomed?.appKeys?.join(",") || id);
      if (pendingBreakGlass?.ruleId === id) cancelBreakGlass();
      persist();
      showToast("Rule deleted.", "ok");
    }
  }
  if (action === "rename-rule-app") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r) return;
    const current = (r.appKeys || [])[0] || "";
    const next = prompt("App key for this rule", current);
    if (next == null) return;
    const app = next.trim().slice(0, 80);
    if (!app) {
      showToast("App key cannot be empty.", "error");
      return;
    }
    const clash = (state.blockRules || []).find(
      (other) =>
        other.id !== r.id &&
        (other.appKeys || []).some((k) => String(k).toLowerCase() === app.toLowerCase())
    );
    if (clash) {
      showToast("Another rule already uses that app key.", "error");
      return;
    }
    r.appKeys = [app];
    appendAudit(state, "block.rule_rename", app);
    persist();
    showToast(`Rule app key set to ${app}.`, "ok");
  }
  if (action === "disarm-all") {
    let n = 0;
    for (const r of state.blockRules || []) {
      if (r.armed) {
        r.armed = false;
        n += 1;
      }
    }
    if (n) {
      appendAudit(state, "block.disarm_all", `${n}`);
      persist();
      showToast(`Disarmed ${n} rule${n === 1 ? "" : "s"}.`, "ok");
    }
  }
  if (action === "arm-all") {
    if (!canArmBlocks(state)) {
      showToast("Complete Attention map + Ally admin first.", "error");
      return;
    }
    let n = 0;
    for (const r of state.blockRules || []) {
      if (!r.armed && (r.appKeys || []).length) {
        r.armed = true;
        n += 1;
      }
    }
    if (n) {
      appendAudit(state, "block.arm_all", `${n}`);
      persist();
      showToast(`Armed ${n} rule${n === 1 ? "" : "s"}.`, "ok");
    }
  }
  if (action === "save-name") {
    state.user.displayName = ($("#setup-name")?.value || "").trim().slice(0, 80);
    appendAudit(state, "user.name", state.user.displayName || "(cleared)");
    persist();
    showToast(state.user.displayName ? `Hi, ${state.user.displayName}.` : "Name cleared.", "ok");
  }
  if (action === "save-display") {
    state.ui.density = $("#setup-compact")?.checked ? "compact" : "comfortable";
    state.ui.reduceMotion = !!$("#setup-reduce-motion")?.checked;
    state.ui.highContrast = !!$("#setup-contrast")?.checked;
    appendAudit(
      state,
      "ui.display",
      `${state.ui.density},${state.ui.reduceMotion},${state.ui.highContrast}`
    );
    persist();
    showToast("Display preferences saved.", "ok");
  }
  if (action === "clear-audit") {
    const n = (state.audit || []).length;
    if (!n) return;
    if (!confirm(`Clear ${n} activity log entries on this device?`)) return;
    state.audit = [];
    appendAudit(state, "audit.clear", `${n}`);
    persist();
    showToast("Activity log cleared.", "ok");
  }
  if (action === "export-audit") {
    const rows = state.audit || [];
    if (!rows.length) {
      showToast("Activity log is empty.", "ok");
      return;
    }
    const text = rows
      .map((a) => `${a.ts || ""}\t${a.tool || ""}\t${(a.detail || "").replace(/\t/g, " ")}`)
      .join("\n");
    const blob = new Blob([`ts\ttool\tdetail\n${text}\n`], { type: "text/tab-separated-values" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aily-audit-${todayISO()}.tsv`;
    a.click();
    URL.revokeObjectURL(url);
    appendAudit(state, "audit.export", `${rows.length}`);
    persist();
    showToast("Audit TSV downloaded (local only).", "ok");
  }
  if (action === "export-today-plan") {
    const list = todayCommitments();
    if (!list.length) {
      showToast("No commitments today.", "ok");
      return;
    }
    const text = formatDayPlanText({
      dayISO: todayISO(),
      intention: state.ui.dailyIntention,
      note: state.ui.dailyNote,
      commitments: list,
      targets: state.targets,
    });
    const blob = new Blob([text + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aily-plan-${todayISO()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    appendAudit(state, "plan.export_today", `${list.length}`);
    persist();
    showToast("Today plan exported (local file).", "ok");
  }
  if (action === "copy-today-plan") {
    const list = todayCommitments();
    if (!list.length) {
      showToast("No commitments today.", "ok");
      return;
    }
    const text = formatDayPlanText({
      dayISO: todayISO(),
      intention: state.ui.dailyIntention,
      note: state.ui.dailyNote,
      commitments: list,
      targets: state.targets,
    });
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => {
          appendAudit(state, "plan.copy_today", `${list.length}`);
          persist();
          showToast("Today plan copied.", "ok");
        },
        () => showToast("Could not copy.", "error")
      );
    } else {
      showToast("Clipboard unavailable.", "error");
    }
  }
  if (action === "pull-stale-today") {
    const d = todayISO();
    const stale = stalePendingCommitments(state.commitments || [], d);
    if (!stale.length) {
      showToast("No stale open items.", "ok");
      return;
    }
    if (
      !confirm(
        `Pull ${stale.length} open item${stale.length === 1 ? "" : "s"} from earlier days onto today? Replan if over capacity.`
      )
    ) {
      return;
    }
    pushUndo({
      type: "defer-tomorrow",
      payload: stale.map((c) => ({ id: c.id, prevDate: c.planDate })),
    });
    for (const c of stale) c.planDate = d;
    appendAudit(state, "plan.pull_stale", `${stale.length}`);
    persist();
    showToast(
      `Pulled ${stale.length} to today. Press Z to undo. Replan if overloaded.`,
      "ok",
      5000
    );
  }
  if (action === "drop-stale") {
    const d = todayISO();
    const stale = stalePendingCommitments(state.commitments || [], d);
    if (!stale.length) {
      showToast("No stale open items.", "ok");
      return;
    }
    if (
      !confirm(
        `Drop ${stale.length} open item${stale.length === 1 ? "" : "s"} from earlier days? (Undo with Z.)`
      )
    ) {
      return;
    }
    pushUndo({
      type: "hide-done",
      payload: stale.map((c) => ({ id: c.id, prevStatus: c.status })),
    });
    for (const c of stale) c.status = "dropped";
    appendAudit(state, "plan.drop_stale", `${stale.length}`);
    persist();
    showToast(`Dropped ${stale.length} stale item${stale.length === 1 ? "" : "s"}. Z undoes.`, "ok", 4500);
  }
  if (action === "start-focus-15") {
    startFocusMinutes(15);
  }
  if (action === "start-focus-25") {
    startFocusMinutes(25);
  }
  if (action === "start-focus-50") {
    startFocusMinutes(50);
  }
  if (action === "extend-focus-10") {
    const ends = state.ui.focusSessionEndsAt || 0;
    if (!ends || ends <= Date.now()) {
      startFocusMinutes(10);
      return;
    }
    state.ui.focusSessionEndsAt = ends + 10 * 60_000;
    appendAudit(state, "focus.extend", "10m");
    persist();
    showToast("Focus extended +10m.", "ok");
  }
  if (action === "snooze-intention-1h") {
    skipIntentionThisSession = true;
    state.ui.intentionSkipUntil = Date.now() + 60 * 60 * 1000;
    appendAudit(state, "intention.snooze", "1h");
    if (pendingIntention) {
      queueCommitment(pendingIntention);
    } else {
      persist();
      showToast("Intention checks snoozed for 1 hour.", "ok");
    }
  }
  if (action === "save-capacity") {
    const hours = Number($("#setup-hours")?.value);
    const nights = Number($("#setup-nights")?.value);
    if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
      showToast("Weekly hours must be between 1 and 168.", "error");
      return;
    }
    if (!Number.isInteger(nights) || nights < 1 || nights > 7) {
      showToast("Nights/week must be a whole number from 1–7.", "error");
      return;
    }
    const softCheck = checkSoftCapSum(softCaps(), hours);
    if (!softCheck.ok) {
      showToast(
        `Weekly ${hours}h is below soft-cap sum ${softCheck.sum.toFixed(1)}h. Lower soft hours on targets first.`,
        "error",
        5500
      );
      return;
    }
    state.user.weeklyCapacityHours = hours;
    state.user.nightsPerWeek = nights;
    appendAudit(state, "capacity.save", `${hours}h / ${nights} nights`);
    persist();
    showToast(
      `Capacity updated · day soft cap ≈ ${dailySoftCapMinutes(hours, nights)|0}m.`,
      "ok"
    );
  }
  if (action === "revoke-usage") {
    const revokeCopy = usesAndroidUsage
      ? "Turn off AIly usage reads? Live Android totals disappear now; revoke system Usage Access separately in Android Settings. Saved manual samples remain."
      : usesWindowsUsage
        ? "Stop Windows foreground tracking and clear this session’s native totals? Saved manual samples remain."
      : "Revoke usage tracking? Session auto-log stops; samples stay until you clear them.";
    if (!confirm(revokeCopy)) return;
    platformUsageSamples = [];
    let nativeRevokeConfirmed = true;
    try {
      await usageBackend.revokePermission?.();
    } catch {
      nativeRevokeConfirmed = false;
      showToast(
        "Local consent is off, but AIly could not confirm the native monitor stopped. Close AIly to stop it completely.",
        "error",
        7000,
      );
    }
    state.tutorial.permissions.usage = false;
    nativeUsageConsentPending = false;
    nativeUsageConsentWasStored = false;
    platformUsageSamples = [];
    platformUsageStatus = usesNativeUsage ? "revoked" : "unsupported";
    usageTracker?.stop();
    usageTracker = null;
    appendAudit(state, "permission.revoke", "usage");
    persist();
    if (nativeRevokeConfirmed) showToast("Usage permission revoked.", "ok");
  }
  if (action === "revoke-admin") {
    if (!confirm("Revoke block admin? Armed rules will disarm.")) return;
    state.tutorial.permissions.blockAdmin = false;
    for (const r of state.blockRules || []) r.armed = false;
    appendAudit(state, "permission.revoke", "blockAdmin");
    persist();
    showToast("Block admin revoked; rules disarmed.", "ok");
  }
  if (action === "breakglass-cancel") {
    cancelBreakGlass();
  }
  if (action === "breakglass-confirm") {
    completeBreakGlass();
  }
  if (action === "set-delay") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r) return;
    const policy = breakGlassPolicy(r);
    const raw = prompt("Break-glass delay (seconds)", String(policy.delaySec));
    if (raw == null) return;
    let delaySec = Number(raw);
    if (!Number.isFinite(delaySec) || delaySec < 0) {
      showToast("Delay must be 0–600 seconds.", "error");
      return;
    }
    delaySec = Math.min(600, Math.floor(delaySec));
    r.breakGlass = {
      ...(r.breakGlass || {}),
      delaySec,
      requireReason: policy.requireReason,
      dailyLimit: policy.dailyLimit,
    };
    appendAudit(state, "block.delay", `${r.appKeys.join(",")}:${delaySec}`);
    persist();
    showToast(`Break-glass delay set to ${delaySec}s.`, "ok");
  }
  if (action === "set-daily-limit") {
    const r = state.blockRules.find((x) => x.id === id);
    if (!r) return;
    const policy = breakGlassPolicy(r);
    const raw = prompt(
      "Daily break-glass limit (empty = unlimited)",
      policy.dailyLimit != null ? String(policy.dailyLimit) : ""
    );
    if (raw == null) return;
    let dailyLimit = null;
    if (String(raw).trim() !== "") {
      dailyLimit = Number(raw);
      if (!Number.isFinite(dailyLimit) || dailyLimit < 0 || dailyLimit > 100) {
        showToast("Limit must be 0–100 or empty.", "error");
        return;
      }
      dailyLimit = Math.floor(dailyLimit);
    }
    r.breakGlass = {
      ...(r.breakGlass || {}),
      delaySec: policy.delaySec,
      requireReason: policy.requireReason,
      dailyLimit,
    };
    appendAudit(
      state,
      "block.limit",
      `${r.appKeys.join(",")}:${dailyLimit == null ? "none" : dailyLimit}`
    );
    persist();
    showToast(
      dailyLimit == null ? "Daily limit cleared." : `Daily break-glass limit ${dailyLimit}.`,
      "ok"
    );
  }
  if (action === "reset-demo") {
    if (confirm("Reset all local AIly demo data?")) {
      usageTracker?.stop();
      usageTracker = null;
      if (pendingBreakGlass?.timer) window.clearInterval(pendingBreakGlass.timer);
      state = defaultState();
      lastSave = null;
      pendingIntention = null;
      allyProposal = null;
      pendingBreakGlass = null;
      helpOpen = false;
      updateBannerDismissed = false;
      undoStack = [];
      document.title = "AIly — Your AI Ally";
      persistWithOutcome(
        "Demo data reset.",
        "Demo data reset for this session only. Stored data will return on refresh unless storage is unblocked.",
        7000
      );
    }
  }
  if (action === "seed-demo") {
    const hasData =
      (state.targets || []).length > 0 ||
      (state.commitments || []).length > 0 ||
      (state.blockRules || []).length > 0;
    if (hasData && !confirm("You already have data. Replace with a sample journey?")) return;
    if (!hasData && !confirm("Load a sample journey so you can explore AIly quickly?")) return;
    seedDemoJourney({ keepName: true });
  }
  if (action === "export-backup") {
    downloadBackup();
  }
  if (action === "prune-audit") {
    const before = (state.audit || []).length;
    if (!before) return;
    if (!confirm("Remove activity log entries older than 45 days?")) return;
    const result = pruneAuditEntries(state.audit || [], 45, todayISO());
    state.audit = result.audit;
    appendAudit(state, "audit.prune", `${result.removed}`);
    persist();
    showToast(
      result.removed
        ? `Pruned ${result.removed} old log entr${result.removed === 1 ? "y" : "ies"}.`
        : "Nothing older than 45 days.",
      "ok"
    );
  }
  if (action === "copy-summary") {
    const week = weekJourneyStats(state);
    const days = weekDayBreakdown(state);
    const text = formatWeekHonestyText({
      dayISO: todayISO(),
      version: SITE_VERSION.id,
      intention: state.ui.dailyIntention,
      note: state.ui.dailyNote,
      todayPlannedMin: plannedMinutes(),
      ...usageHonestyFields(usageReading()),
      week,
      days: days.days,
      reflection: weekReflection(week),
    });
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => {
          appendAudit(state, "state.copy_summary", "ok");
          persist();
          showToast("Honesty summary copied.", "ok");
        },
        () => showToast("Could not copy.", "error")
      );
    } else {
      showToast("Clipboard unavailable.", "error");
    }
  }
  if (action === "dismiss-install") {
    state.ui.installBannerDismissed = true;
    persist();
  }
  if (action === "return-still-yes") {
    if (activeReturnNudge) {
      appendAudit(
        state,
        "ally.return_still",
        activeReturnNudge.intention || (activeReturnNudge.focusActive ? "focus" : "keep")
      );
      persist();
      showToast("Still this. Protect the next stretch on purpose.", "ok");
    }
    dismissReturnNudge();
    return;
  }
  if (action === "return-change") {
    if (activeReturnNudge) {
      appendAudit(state, "ally.return_change", activeReturnNudge.intention || "none");
    }
    dismissReturnNudge();
    state.ui.checkInOpen = true;
    persist();
    requestAnimationFrame(() => $("#checkin-intention")?.focus());
    return;
  }
  if (action === "return-choose-next") {
    if (activeReturnNudge) {
      appendAudit(state, "ally.return_choose", `${activeReturnNudge.openPending} open`);
    }
    dismissReturnNudge();
    if (state.ui.tab !== "today") {
      state.ui.tab = "today";
      persist();
    }
    showToast("Choose the next stretch from Today.", "ok");
    return;
  }
  if (action === "dismiss-update") {
    updateBannerDismissed = true;
    renderInstallBanner();
  }
  if (action === "apply-update") {
    const waiting = swRegistration?.waiting;
    if (!waiting) {
      window.location.reload();
      return;
    }
    watchServiceWorkerUpdates._reloading = true;
    waiting.postMessage({ type: "SKIP_WAITING" });
    // Fallback if controllerchange is slow
    window.setTimeout(() => window.location.reload(), 800);
  }
  if (action === "install-app") {
    if (!deferredInstall) {
      showToast("PWA install isn’t offered in this browser. Use Download Windows package, or Edge/Chrome’s Install menu.", "error", 5000);
      return;
    }
    deferredInstall
      .prompt()
      .then(() => deferredInstall.userChoice)
      .then((choice) => {
        appendAudit(state, "app.install_prompt", choice?.outcome || "unknown");
        deferredInstall = null;
        persist();
      })
      .catch(() => {
        showToast("Install prompt failed.", "error");
      });
  }
  if (action === "apply-activity-filter") {
    state.ui.activityFilter = ($("#activity-filter")?.value || "").trim().slice(0, 80);
    persist();
  }
  if (action === "clear-activity-filter") {
    state.ui.activityFilter = "";
    persist();
  }
  if (action === "copy-version") {
    const text = `AIly ${SITE_VERSION.id}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast("Version copied.", "ok"),
        () => showToast(text, "ok", 4000)
      );
    } else {
      showToast(text, "ok", 4000);
    }
  }
});


window.addEventListener("online", () => {
  renderNetStatus();
  $("#tray-status").textContent = trayLabel();
});
window.addEventListener("offline", () => {
  renderNetStatus();
  $("#tray-status").textContent = trayLabel();
  showToast("You’re offline. AIly still works from the local shell.", "ok");
});

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  renderInstallBanner();
});

window.addEventListener("appinstalled", () => {
  deferredInstall = null;
  state.ui.installBannerDismissed = true;
  appendAudit(state, "app.installed", SITE_VERSION.id);
  persist();
  showToast("PWA installed. This is not the Windows package and cannot hard-block apps.", "ok", 4500);
});

// First visit: open tutorial
if (!isReady(state)) state.ui.tutorialOpen = true;

render();
dismissBootSplash();
void usageBackendReady.then(() => {
  render();
  initNativeShell();
  syncUsageTracker();
});
syncUsageTracker();
watchServiceWorkerUpdates();
void markDesktopReady();

document.addEventListener("visibilitychange", () => {
  usageTracker?.onVisibilityOrFocus();
  if (document.visibilityState === "hidden") {
    lastHiddenAt = Date.now();
    usageTracker?.flush();
  } else if (document.visibilityState === "visible" && lastHiddenAt) {
    const awayMin = (Date.now() - lastHiddenAt) / 60000;
    lastHiddenAt = 0;
    maybeReturnNudge(awayMin);
  }
});
window.addEventListener("focus", () => {
  usageTracker?.onVisibilityOrFocus();
  reconcileLiveNotificationPermission({ announce: true });
  if (usesNativeUsage) void refreshPlatformUsage({ force: true, fromSettings: true });
});
window.addEventListener("blur", () => usageTracker?.onVisibilityOrFocus());
window.addEventListener("pagehide", () => usageTracker?.flush());

// Focus tray tick (1s) when a session is active
window.setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (!focusRemainingLabel()) return;
  $("#tray-status").textContent = trayLabel();
  if (state.ui.tab === "today" && !state.ui.tutorialOpen) {
    const focusEl = $("#today-focus-remaining");
    if (focusEl) {
      const label = focusRemainingLabel();
      if (label) focusEl.textContent = label;
    }
  }
  const ended = endFocusSessionIfNeeded();
  if (ended) {
    persist();
    showToast("Focus session complete. How did you spend it?", "ok", 4000);
    try {
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted" &&
        state.tutorial.permissions.notifications
      ) {
        new Notification("AIly · Focus complete", {
          body: state.ui.dailyIntention
            ? `Intention was: ${state.ui.dailyIntention.slice(0, 90)}`
            : "Pause — does the next hour still match what you want?",
          icon: "icons/icon-192.png",
          tag: "aily-focus-end",
        });
      }
    } catch {
      /* ignore */
    }
  }
}, 1000);


/** Idle tick: update tray + Today session/focus text nodes without rebuilding panels. */
function refreshIdleChrome() {
  const tray = $("#tray-status");
  if (tray) tray.textContent = trayLabel();

  if (state.ui.tab !== "today" || state.ui.tutorialOpen) return;

  const mins = sessionMinutes();
  const sessionEl = $("#today-session-mins");
  if (sessionEl) {
    sessionEl.textContent = `${mins}m`;
    const sessionLine = $("#today-session-line");
    if (sessionLine) sessionLine.hidden = mins < 1;
  }

  const focusEl = $("#today-focus-remaining");
  if (focusEl) {
    const label = focusRemainingLabel();
    if (label) focusEl.textContent = label;
  }
}

// Refresh session clock / tray occasionally while visible — no full panel rebuild.
window.setInterval(() => {
  if (document.visibilityState === "visible" && !state.ui.tutorialOpen) {
    refreshIdleChrome();
  }
  // Periodic flush so multi-minute sessions land without waiting for hide
  if (usageTracker?.isRunning()) usageTracker.flush();
  if (usesNativeUsage && state.tutorial.permissions.usage && state.ui.tab === "usage") {
    void refreshPlatformUsage();
  }
}, 30_000);

// Test hook: fire without waiting for the 30s timer.
document.addEventListener("aily:idle-tick", () => {
  if (document.visibilityState === "visible" && !state.ui.tutorialOpen) {
    refreshIdleChrome();
  }
});

// Light keyboard nav for desktop dogfood (ignore when typing).
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  // Modal keys belong to the open decision, never to tabs or background shortcuts.
  if (topVisibleModal()) return;
  if (e.key === "Escape") {
    if (activeReturnNudge) {
      dismissReturnNudge();
      return;
    }
    if (pendingBreakGlass) {
      cancelBreakGlass();
      return;
    }
    if (pendingIntention) {
      pendingIntention = null;
      renderIntentionModal();
      return;
    }
    if (state.ui.checkInOpen) {
      skipCheckIn();
      return;
    }
    if (state.ui.tutorialOpen) {
      state.ui.tutorialOpen = false;
      persist();
      return;
    }
    if (helpOpen) {
      helpOpen = false;
      renderHelpModal();
      return;
    }
    if (moreOpen) {
      closeMoreSheet();
      return;
    }
    if (allyProposal) {
      allyProposal = null;
      render();
      return;
    }
    return;
  }
  const map = {
    "1": "today",
    "2": "targets",
    "3": "review",
    "4": "usage",
    "5": "blocks",
    "6": "setup",
    "7": "activity",
  };
  if (map[e.key]) {
    state.ui.tab = map[e.key];
    moreOpen = false;
    persist();
  }
  if (e.key === "f" || e.key === "F") {
    if (!focusRemainingLabel()) startFocusMinutes(25);
  }
  if (e.key === "p" || e.key === "P") {
    if (isReady(state) && state.ui.tab === "today") runAllyPropose();
  }
  if (e.key === "i" || e.key === "I") {
    if (isReady(state)) {
      state.ui.checkInOpen = true;
      renderCheckInModal();
      requestAnimationFrame(() => $("#checkin-intention")?.focus());
    }
  }
  if (e.key === "r" || e.key === "R") {
    state.ui.tab = "review";
    persist();
  }
  if (e.key === "b" || e.key === "B") {
    state.ui.tab = "blocks";
    persist();
  }
  if (e.key === "?" && !state.ui.tutorialOpen) {
    helpOpen = true;
    renderHelpModal();
  }
  if ((e.key === "z" || e.key === "Z") && !e.shiftKey) {
    undoLast();
  }
  if (e.key === "u" || e.key === "U") {
    if (undoStack.length) undoLast();
  }
});

function secondaryIcon(label, iconName, attributes = "") {
  return `<button type="button" class="icon-button icon-control" aria-label="${escapeHtml(label)}" data-label="${escapeHtml(label)}" ${attributes}>${icon(iconName)}</button>`;
}

// Anchor tooltips to their controls and flip them away from viewport edges/nav.
function positionControlTooltip(eventOrControl) {
  const control = eventOrControl?.classList?.contains("icon-control")
    ? eventOrControl
    : iconControlFrom(eventOrControl?.target);
  if (!control) return;
  const rect = control.getBoundingClientRect();
  const tooltip = getComputedStyle(control, "::after");
  const context = document.createElement("canvas").getContext("2d");
  context.font = `${tooltip.fontWeight} ${tooltip.fontSize} ${tooltip.fontFamily}`;
  const labelWidth = context.measureText(control.dataset.label || "").width
    + parseFloat(tooltip.paddingLeft) + parseFloat(tooltip.paddingRight)
    + parseFloat(tooltip.borderLeftWidth) + parseFloat(tooltip.borderRightWidth);
  const maxWidth = Math.min(240, window.innerWidth - 16);
  control.classList.toggle("tooltip-wrap", labelWidth > maxWidth);
  control.classList.toggle("tooltip-right", rect.left + Math.min(labelWidth, maxWidth) > window.innerWidth - 8);
  const nav = document.querySelector("nav.side");
  const navPosition = nav && getComputedStyle(nav).position;
  const navTop = nav && ["fixed", "sticky"].includes(navPosition)
    ? nav.getBoundingClientRect().top : window.innerHeight;
  control.classList.toggle("tooltip-above", rect.bottom + 48 > Math.min(window.innerHeight, navTop));
}

function iconControlFrom(target) {
  const element = target instanceof Element ? target : target?.parentElement;
  return element?.closest?.(".icon-control") || null;
}

const touchTipTimers = new WeakMap();
const longPressTimers = new WeakMap();
let lastIconPointerType = "";
let lastTouchPointerAt = 0;

function locateIconControl(identity) {
  if (!identity) return null;
  if (identity.id) {
    const byId = document.getElementById(identity.id);
    if (byId?.classList.contains("icon-control")) return byId;
  }
  if (identity.action) {
    return document.querySelector(`.icon-control[data-action="${CSS.escape(identity.action)}"]`);
  }
  return null;
}

function showTouchTip(control) {
  if (!control) return;
  positionControlTooltip(control);
  const pending = touchTipTimers.get(control);
  if (pending) clearTimeout(pending);
  control.classList.add("is-tip-visible");
  touchTipTimers.set(control, setTimeout(() => {
    control.classList.remove("is-tip-visible");
    touchTipTimers.delete(control);
  }, 1500));
}

function clearLongPress(control) {
  const timer = longPressTimers.get(control);
  if (!timer) return;
  clearTimeout(timer);
  longPressTimers.delete(control);
}

function revealTouchTip(control) {
  const identity = {
    id: control.id || "",
    action: control.getAttribute("data-action") || "",
  };
  const apply = () => {
    const live = control.isConnected ? control : locateIconControl(identity);
    if (live) showTouchTip(live);
  };
  apply();
  // Add to plan and other actions replace the control during this click.
  queueMicrotask(() => {
    const live = locateIconControl(identity);
    if (live) showTouchTip(live);
  });
}

document.addEventListener("pointerdown", (event) => {
  const control = iconControlFrom(event.target);
  const touchLike = event.pointerType === "touch" || event.pointerType === "pen";
  if (touchLike) lastTouchPointerAt = Date.now();
  if (event.pointerType === "mouse" && Date.now() - lastTouchPointerAt < 700) return;
  if (control) lastIconPointerType = event.pointerType || "";
  if (!control) return;
  const hoverNone = window.matchMedia?.("(hover: none)")?.matches;
  if (!touchLike && !hoverNone) return;
  clearLongPress(control);
  longPressTimers.set(control, setTimeout(() => {
    longPressTimers.delete(control);
    if (control.isConnected) showTouchTip(control);
  }, 500));
}, true);

function endIconLongPress(event) {
  const control = iconControlFrom(event.target);
  if (control) clearLongPress(control);
}
document.addEventListener("pointerup", endIconLongPress);
document.addEventListener("pointercancel", endIconLongPress);
document.addEventListener("pointermove", endIconLongPress);

document.addEventListener("click", (event) => {
  const control = iconControlFrom(event.target);
  if (!control) return;
  if (lastIconPointerType !== "touch" && lastIconPointerType !== "pen") return;
  revealTouchTip(control);
});

document.addEventListener("pointerover", positionControlTooltip);
document.addEventListener("focusin", positionControlTooltip);
