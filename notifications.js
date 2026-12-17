// Member notifications: chat messages, @mentions, the daily message, and posted results.
// They work while the site is open (a tab, a background tab, or the installed app):
// a system notification when the page is hidden, an in-page toast when it's visible.
// Settings are kept per device, since notification permission is per browser too.

const STORE_KEY = "broski_notifications_v1";
// Newest member join time this device has already seen.
const MEMBERS_SEEN_KEY = "broski_members_seen_v1";
const DEFAULTS = {
  enabled: false,
  chat: "mentions", // "all" | "mentions" | "off"
  daily: true,
  results: true,
  members: true,
  preview: true,
  quiet: false,
  quietFrom: "22:00",
  quietTo: "07:00"
};

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Splits text into plain and @mention segments for the given member names (longest name wins).
export function splitMentions(text, names) {
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return [{ text }];
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@(${list.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index + m[1].length;
    if (start > last) parts.push({ text: text.slice(last, start) });
    const name = list.find((n) => n.toLowerCase() === m[2].toLowerCase()) || m[2];
    parts.push({ text: `@${m[2]}`, mention: name });
    last = start + 1 + m[2].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function mentionsName(text, name) {
  return !!name && splitMentions(text, [name]).some((part) => part.mention);
}

// "@admin" tags every league admin.
export const ADMIN_MENTION = "admin";

export function mentionsAdmins(text) {
  return mentionsName(text, ADMIN_MENTION);
}

// "@everyone" tags every member, but only counts in an admin's message (the rules only let admins mark one).
export const EVERYONE_MENTION = "everyone";

export function mentionsEveryone(message) {
  return message?.admin === true && mentionsName(message.text || "", EVERYONE_MENTION);
}

export function createNotifications(api) {
  const $ = (id) => document.getElementById(id);
  let S = { ...DEFAULTS };
  try {
    S = { ...S, ...JSON.parse(localStorage.getItem(STORE_KEY) || "{}") };
  } catch {
    // Use defaults.
  }
  const save = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(S));
    } catch {
      // Settings just won't persist.
    }
  };

  const supported = "Notification" in window;
  const permission = () => (supported ? Notification.permission : "unsupported");
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;

  function inQuietHours() {
    if (!S.quiet || !S.quietFrom || !S.quietTo) return false;
    const toMinutes = (v) => {
      const [h, m] = v.split(":").map(Number);
      return h * 60 + m;
    };
    const d = new Date();
    const nowM = d.getHours() * 60 + d.getMinutes();
    const from = toMinutes(S.quietFrom);
    const to = toMinutes(S.quietTo);
    return from <= to ? nowM >= from && nowM < to : nowM >= from || nowM < to;
  }

  // ---------- delivery ----------
  function toast({ title, body, section }) {
    let box = $("notifyToasts");
    if (!box) {
      box = document.createElement("div");
      box.id = "notifyToasts";
      box.className = "notify-toasts";
      box.setAttribute("role", "status");
      box.setAttribute("aria-live", "polite");
      document.body.append(box);
    }
    const el = document.createElement("button");
    el.type = "button";
    el.className = "notify-toast";
    el.innerHTML = `<strong>${api.escapeHtml(title)}</strong>${body ? `<span>${api.escapeHtml(body)}</span>` : ""}`;
    const close = () => {
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 250);
    };
    el.addEventListener("click", () => {
      if (section) api.goTo(section);
      close();
    });
    box.append(el);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(close, 7000);
  }

  async function systemNotify({ title, body, section, tag }) {
    if (permission() !== "granted") return false;
    const options = {
      body,
      tag,
      icon: "./icon-192.png",
      badge: "./badge-96.png",
      data: { section: section || "home" }
    };
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) {
        await reg.showNotification(title, options);
        return true;
      }
      const n = new Notification(title, options);
      n.onclick = () => {
        window.focus();
        if (section) api.goTo(section);
        n.close();
      };
      return true;
    } catch (error) {
      console.error("Could not show notification", error);
      return false;
    }
  }

  async function deliver(note, { force = false } = {}) {
    if (!force && (!S.enabled || !api.isMember() || inQuietHours())) return;
    if (document.visibilityState === "visible") {
      toast(note);
      return;
    }
    await systemNotify(note);
  }

  // ---------- events from the app ----------
  function onChatMessage(message) {
    if (!S.enabled || S.chat === "off") return;
    const me = api.myName();
    if (me && message.name.toLowerCase() === me.toLowerCase()) return;
    const mentionedByName = mentionsName(message.text, me)
      || Boolean(me && message.replyTo?.name?.toLowerCase() === me.toLowerCase());
    const mentionedAsAdmin = !mentionedByName && api.isAdmin() && mentionsAdmins(message.text);
    const mentionedEveryone = !mentionedByName && !mentionedAsAdmin && mentionsEveryone(message);
    const mentioned = mentionedByName || mentionedAsAdmin || mentionedEveryone;
    if (S.chat === "mentions" && !mentioned) return;
    // Already looking at this topic: no need to announce it.
    if (document.visibilityState === "visible" && api.isViewingChatTopic(message.topic)) return;
    const title = mentionedByName
      ? `${message.name} ${message.replyTo?.name?.toLowerCase() === me.toLowerCase() ? "replied to you" : "mentioned you"} in ${message.topic}`
      : mentionedAsAdmin
        ? `${message.name} tagged admins in ${message.topic}`
        : mentionedEveryone
          ? `${message.name} tagged everyone in ${message.topic}`
          : `${message.name} in ${message.topic}`;
    deliver({
      title,
      body: S.preview ? message.text.slice(0, 140) : "New Group Chat message",
      section: "hub",
      tag: mentioned ? `mention-${message.id}` : `chat-${message.topic}`
    });
  }

  function onDailyMessage(message) {
    if (!S.daily || !message?.text) return;
    deliver({
      title: message.isPoll ? "New daily poll" : "New daily message",
      body: S.preview ? message.text.slice(0, 140) : "",
      section: "home",
      tag: "daily"
    });
  }

  function onResults({ round, winner, updated }) {
    if (!S.results) return;
    const label = round ? `R${round.round}${round.track ? ` · ${round.track}` : ""}` : "the latest race";
    deliver({
      title: updated ? `Results updated: ${label}` : `Results are in: ${label}`,
      body: winner ? `🏆 ${winner} takes the win` : "Standings have been updated.",
      section: "results",
      tag: `results-${round?.id || "latest"}`
    });
  }

  // Members who joined since this device last checked. The first check on a device only sets the baseline.
  function onMembers(members, myUid) {
    let seen = null;
    try {
      seen = Number(localStorage.getItem(MEMBERS_SEEN_KEY)) || null;
    } catch {
      // No storage: nothing to compare against.
    }
    // Sign-in still settling: check again on the next refresh rather than lose the news.
    if (S.enabled && !api.isMember()) return;
    const newest = Math.max(0, ...members.map((m) => Number(m.createdAt) || 0));
    if (!newest) return;
    if (newest > (seen || 0)) {
      try {
        localStorage.setItem(MEMBERS_SEEN_KEY, String(newest));
      } catch {
        // Will announce again next time.
      }
    }
    if (!seen || !S.members) return;
    const joined = members
      .filter((m) => (Number(m.createdAt) || 0) > seen && m.uid !== myUid && m.name)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!joined.length) return;
    const names = joined.map((m) => m.name);
    deliver({
      title: joined.length === 1 ? "New member joined" : `${joined.length} new members joined`,
      body: names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", "),
      section: "drivers",
      tag: "members"
    });
  }

  // ---------- settings tab ----------
  function statusText() {
    if (!supported) {
      return isIos && !isStandalone
        ? "On iPhone and iPad, add this site to your Home Screen (Share → Add to Home Screen) and open it from there to get system notifications. Until then you'll see pop-ups inside the site."
        : "This browser can't show system notifications. You'll see pop-ups inside the site instead.";
    }
    if (permission() === "denied") {
      return "Notifications are blocked for this site in your browser settings. Allow them there to get system notifications; pop-ups inside the site still work.";
    }
    if (permission() === "default" && S.enabled) return "Tap “Allow notifications” so they can appear while the site is in the background.";
    return "";
  }

  function render() {
    const form = $("notifySettings");
    if (!form) return;
    $("notifyEnabled").checked = S.enabled;
    $("notifyChat").value = S.chat;
    $("notifyDaily").checked = S.daily;
    $("notifyResults").checked = S.results;
    $("notifyMembers").checked = S.members;
    $("notifyPreview").checked = S.preview;
    $("notifyQuiet").checked = S.quiet;
    $("notifyQuietFrom").value = S.quietFrom;
    $("notifyQuietTo").value = S.quietTo;
    form.querySelectorAll("[data-notify-option]").forEach((el) => { el.disabled = !S.enabled; });
    $("notifyQuietFrom").disabled = !S.enabled || !S.quiet;
    $("notifyQuietTo").disabled = !S.enabled || !S.quiet;
    $("notifyAllow").classList.toggle("hidden", !(supported && permission() === "default" && S.enabled));
    const text = statusText();
    $("notifyStatus").textContent = text;
    $("notifyStatus").classList.toggle("hidden", !text);
  }

  async function askPermission() {
    if (supported && permission() === "default") {
      try {
        await Notification.requestPermission();
      } catch {
        // Older Safari uses a callback; ignore.
      }
    }
    render();
  }

  function init() {
    if (!$("notifySettings")) return;
    $("notifyEnabled").addEventListener("change", async (event) => {
      S.enabled = event.target.checked;
      save();
      render();
      if (S.enabled) await askPermission();
    });
    $("notifyAllow").addEventListener("click", askPermission);
    const bind = (id, key, prop = "checked") => $(id).addEventListener("change", (event) => {
      S[key] = event.target[prop];
      save();
      render();
    });
    bind("notifyChat", "chat", "value");
    bind("notifyDaily", "daily");
    bind("notifyResults", "results");
    bind("notifyMembers", "members");
    bind("notifyPreview", "preview");
    bind("notifyQuiet", "quiet");
    bind("notifyQuietFrom", "quietFrom", "value");
    bind("notifyQuietTo", "quietTo", "value");
    $("notifyTest").addEventListener("click", async () => {
      const note = { title: "Broski Racing League", body: "Notifications are working 🏁", section: "settings", tag: "test" };
      toast(note);
      if (await systemNotify(note)) $("notifyTestStatus").textContent = "Sent. You should see a system notification and a pop-up here.";
      else $("notifyTestStatus").textContent = "Shown as a pop-up here. System notifications aren't allowed on this device yet.";
    });
    navigator.serviceWorker?.addEventListener("message", (event) => {
      if (event.data?.type === "notification-click" && event.data.section) api.goTo(event.data.section);
    });
    render();
  }

  init();

  return { onChatMessage, onDailyMessage, onResults, onMembers, render };
}
