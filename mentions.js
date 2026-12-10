// "@name" autocomplete for a textarea: typing @ and the start of a member's name
// lists matching members; pick one with a click, Enter or Tab.

const MAX_RESULTS = 6;

export function attachMentionAutocomplete(textarea, getNames) {
  const list = document.createElement("div");
  list.className = "mention-list hidden";
  list.setAttribute("role", "listbox");
  list.id = `${textarea.id}MentionList`;
  textarea.parentElement.classList.add("mention-host");
  textarea.after(list);
  textarea.setAttribute("aria-autocomplete", "list");
  textarea.setAttribute("aria-controls", list.id);

  let matches = [];
  let active = 0;
  let start = -1;

  const close = () => {
    matches = [];
    start = -1;
    list.classList.add("hidden");
    list.innerHTML = "";
    textarea.setAttribute("aria-expanded", "false");
    textarea.removeAttribute("aria-activedescendant");
  };

  // The "@query" just before the caret, or null.
  function currentQuery() {
    const caret = textarea.selectionStart;
    if (caret !== textarea.selectionEnd) return null;
    const before = textarea.value.slice(0, caret);
    const at = before.lastIndexOf("@");
    if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
    const q = before.slice(at + 1);
    if (q.length > 40 || /[\n@]/.test(q) || /^\s/.test(q)) return null;
    return { at, q };
  }

  function draw() {
    list.innerHTML = "";
    matches.forEach((name, i) => {
      const option = document.createElement("div");
      option.className = `mention-option${i === active ? " active" : ""}`;
      option.id = `${list.id}_${i}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(i === active));
      option.textContent = `@${name}`;
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        pick(i);
      });
      list.append(option);
    });
    list.classList.remove("hidden");
    textarea.setAttribute("aria-expanded", "true");
    textarea.setAttribute("aria-activedescendant", `${list.id}_${active}`);
  }

  function update() {
    const found = currentQuery();
    if (!found) return close();
    const q = found.q.toLowerCase();
    const names = getNames();
    const score = (name) => {
      const l = name.toLowerCase();
      if (l.startsWith(q)) return 0;
      return l.split(/\s+/).some((word) => word.startsWith(q)) ? 1 : -1;
    };
    // Equal scores keep the caller's order, so pinned entries (like @admin) stay on top.
    matches = names
      .map((name, i) => [name, score(name), i])
      .filter(([, s]) => s >= 0)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2])
      .slice(0, MAX_RESULTS)
      .map(([name]) => name);
    if (!matches.length) return close();
    start = found.at;
    active = Math.min(active, matches.length - 1);
    draw();
  }

  function pick(i) {
    const name = matches[i];
    if (!name || start < 0) return;
    const caret = textarea.selectionStart;
    const insert = `@${name} `;
    const value = textarea.value.slice(0, start) + insert + textarea.value.slice(caret);
    const max = Number(textarea.getAttribute("maxlength")) || Infinity;
    if (value.length <= max) {
      textarea.value = value;
      const pos = start + insert.length;
      textarea.setSelectionRange(pos, pos);
    }
    close();
    textarea.focus();
  }

  textarea.addEventListener("input", () => {
    active = 0;
    update();
  });
  textarea.addEventListener("click", update);
  textarea.addEventListener("keyup", (event) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) update();
  });
  textarea.addEventListener("keydown", (event) => {
    if (!matches.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
      draw();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      pick(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  textarea.addEventListener("blur", () => setTimeout(close, 120));
  textarea.form?.addEventListener("submit", close);

  return { close };
}
