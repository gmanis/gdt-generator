import type { Player } from "./types";

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Editable combobox: click to browse, type to filter, or keep any typed name. */
export function createPlayerPicker(players: Player[], id: string, label: string, value: string, onChange: (name: string) => void): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "player-picker";
  const input = document.createElement("input");
  input.id = id;
  input.type = "text";
  input.value = value;
  input.placeholder = "Select or type…";
  input.autocomplete = "off";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", label);
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", `${id}-options`);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "player-picker-toggle";
  toggle.textContent = "▾";
  toggle.setAttribute("aria-label", `Show ${label} players`);
  toggle.tabIndex = -1;
  const list = document.createElement("div");
  list.id = `${id}-options`;
  list.className = "player-options";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", `${label} players`);
  list.hidden = true;
  const roster = [...players].sort((a, b) => a.sweaterNumber - b.sweaterNumber);
  let options: HTMLButtonElement[] = [];
  let active = -1;
  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };
  const highlight = (index: number) => {
    active = index;
    options.forEach((option, i) => option.setAttribute("aria-selected", String(index === i)));
    if (options[index]) {
      input.setAttribute("aria-activedescendant", options[index].id);
      options[index].scrollIntoView({block: "nearest"});
    }
  };
  const open = (query = "") => {
    list.replaceChildren();
    options = [];
    active = -1;
    input.removeAttribute("aria-activedescendant");
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    roster.filter(player => terms.every(term => normalize(`${player.firstName} ${player.lastName} ${player.sweaterNumber} #${player.sweaterNumber}`).includes(term))).forEach(player => {
      const name = `${player.firstName} ${player.lastName}`;
      const option = document.createElement("button");
      option.type = "button";
      option.id = `${id}-option-${options.length}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.tabIndex = -1;
      option.textContent = `#${player.sweaterNumber} ${name} (${player.positionCode})`;
      option.addEventListener("pointerdown", event => event.preventDefault());
      option.addEventListener("click", () => {
        input.value = name;
        onChange(name);
        close();
        input.focus({preventScroll: true});
      });
      options.push(option);
      list.appendChild(option);
    });
    if (!options.length) {
      const hint = document.createElement("div");
      hint.className = "player-no-results";
      hint.textContent = query.trim() ? "Use typed name" : "Type a player name";
      list.appendChild(hint);
    }
    list.hidden = false;
    list.classList.toggle("align-right", wrapper.getBoundingClientRect().left + 260 > window.innerWidth);
    input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("focus", () => open());
  input.addEventListener("click", () => { if (list.hidden) open(); });
  input.addEventListener("input", () => { onChange(input.value.trim()); open(input.value); });
  input.addEventListener("blur", close);
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.hidden) open();
      if (options.length) highlight(active < 0 ? (event.key === "ArrowDown" ? 0 : options.length - 1) : (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!list.hidden && active >= 0) options[active].click();
      else { onChange(input.value.trim()); close(); }
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") close();
  });
  toggle.addEventListener("pointerdown", event => event.preventDefault());
  toggle.addEventListener("click", () => {
    if (!list.hidden) close();
    else { input.focus(); open(); }
  });
  wrapper.append(input, toggle, list);
  return wrapper;
}
