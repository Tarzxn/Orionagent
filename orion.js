"use strict";

const $ = id => document.getElementById(id);
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#faf9f6" : "#1d1c1a";
  const label = theme === "light" ? "Dark theme" : "Light theme";
  for (const id of ["entryTheme", "themeBtn"]) $(id).textContent = label;
}
applyTheme(localStorage.getItem("orion_theme") === "light" ? "light" : "dark");
for (const id of ["entryTheme", "themeBtn"]) {
  $(id).onclick = () => {
    const theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    localStorage.setItem("orion_theme", theme);
    applyTheme(theme);
  };
}

async function openOrion() {
  const url = new URL(location.href);
  const outcome = url.searchParams.get("github");
  if (outcome) {
    url.searchParams.delete("github");
    history.replaceState(null, "", url);
  }
  try {
    const response = await fetch("/api/account", {cache: "no-store"});
    if (!response.ok) throw new Error();
    const account = await response.json();
    if (account.login && account.user_id) {
      startWorkspace(account.user_id, outcome === "connected");
      return;
    }
    if (!account.enabled) {
      $("entryStatus").textContent = "GitHub sign-in hasn’t been configured for this deployment.";
    } else if (outcome === "failed") {
      $("entryStatus").textContent = "Sign-in didn’t finish. Try again.";
    }
  } catch {
    $("entryStatus").textContent = "Could not check your session. Refresh to try again.";
  }
}

function startWorkspace(userId, justConnected) {
const storagePrefix = "orion_account_" + userId + "_";
const save = (name, value) => localStorage.setItem(storagePrefix + name, JSON.stringify(value));
function load(name, fallback) {
  try {
    return JSON.parse(localStorage.getItem(storagePrefix + name)) ?? fallback;
  } catch {
    return fallback;
  }
}

const token = load("token", null) || Array.from(
  crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")
).join("");
save("token", token);
const chats = load("chats", []);
let current = load("current", null);
let key = load("key", "");
let busy = false;
const failures = new Map();
let drawer = "";
let workspaceOpen = load("workspace_open", false);
let selectedFile = "";
let savedFileContent = "";
let fileRead = 0;
let knownFiles = [];
let focusReturn;
let renderedChat;
const mobile = matchMedia("(max-width: 960px)");
const promptInput = $("prompt");
$("profile").value = load("profile", "quill");
$("mode").value = load("mode", "chat");
$("projectTitle").textContent = load("name", "My workspace");

function setStatus(id, message = "") {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function syncComposer() {
  const isMobile = mobile.matches;
  $(isMobile ? "mobileModel" : "desktopModel").append($("profile"));
  $(isMobile ? "mobileMode" : "desktopMode").append($("mode"));
}

function toggleComposerTools(open) {
  $("mobileMode").hidden = !open;
  $("composerTools").setAttribute("aria-expanded", open);
  if (open) $("mode").focus();
}

$("composerTools").onclick = () => toggleComposerTools($("mobileMode").hidden);
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".mobile-tools")) toggleComposerTools(false);
});

function syncViewport() {
  const viewport = window.visualViewport;
  const keyboard = mobile.matches && viewport && viewport.scale === 1 &&
    window.innerHeight - viewport.height > 100;
  $("app").style.setProperty("--app-height", keyboard ? viewport.height + "px" : "100dvh");
  $("app").classList.toggle("keyboard-open", Boolean(keyboard));
}

window.visualViewport?.addEventListener("resize", syncViewport);
window.addEventListener("resize", syncViewport);
syncViewport();
syncComposer();

function syncPanels() {
  const app = $("app");
  app.classList.toggle("workspace-closed", !workspaceOpen);
  app.classList.toggle("history-open", drawer === "history");
  app.classList.toggle("tools-open", drawer === "tools");
  $("scrim").hidden = !mobile.matches || !drawer;
  $("menuBtn").setAttribute("aria-expanded", drawer === "history");
  $("rightBtn").setAttribute("aria-expanded", mobile.matches ? drawer === "tools" : workspaceOpen);
  $("sidebar").inert = mobile.matches && drawer !== "history";
  $("workspace").inert = mobile.matches ? drawer !== "tools" : !workspaceOpen;
  document.querySelector("main").inert = mobile.matches && Boolean(drawer);
}

function setDrawer(next, trigger) {
  const previous = drawer;
  drawer = next;
  if (trigger) focusReturn = trigger;
  if (next) toggleComposerTools(false);
  syncPanels();
  if (next) $(next === "history" ? "closeHistory" : "closeWorkspace").focus();
  else if (previous) focusReturn?.focus();
}

function toggleWorkspace() {
  if (mobile.matches) {
    setDrawer(drawer === "tools" ? "" : "tools", $("rightBtn"));
    return;
  }
  workspaceOpen = !workspaceOpen;
  save("workspace_open", workspaceOpen);
  syncPanels();
  if (!workspaceOpen) $("rightBtn").focus();
}

$("menuBtn").onclick = () => setDrawer("history", $("menuBtn"));
$("closeHistory").onclick = () => setDrawer("");
$("scrim").onclick = () => setDrawer("");
$("rightBtn").onclick = toggleWorkspace;
$("closeWorkspace").onclick = () => mobile.matches ? setDrawer("") : toggleWorkspace();
mobile.addEventListener("change", () => {
  drawer = "";
  toggleComposerTools(false);
  syncComposer();
  syncViewport();
  syncPanels();
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (!$("mobileMode").hidden) {
    toggleComposerTools(false);
    $("composerTools").focus();
  } else if (drawer) setDrawer("");
});
syncPanels();

function make(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function activeChat() {
  return chats.find(chat => chat.id === current);
}

function updatePrompt() {
  promptInput.style.height = "auto";
  promptInput.style.height = Math.min(promptInput.scrollHeight, 140) + "px";
  $("sendBtn").disabled = busy || !promptInput.value.trim();
}

function renderChats() {
  const query = $("historySearch").value.trim().toLowerCase();
  const rows = chats.filter(chat => chat.title.toLowerCase().includes(query) ||
    chat.messages.some(message => message.content.toLowerCase().includes(query))).map(chat => {
    const button = make("button", "quiet");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(icon.namespaceURI, "use");
    use.setAttribute("href", "#i-chat");
    icon.setAttribute("aria-hidden", "true");
    icon.append(use);
    button.append(icon, make("span", "", chat.title));
    if (chat.id === current) button.setAttribute("aria-current", "true");
    button.onclick = () => {
      current = chat.id;
      save("current", current);
      setStatus("notice");
      render();
      if (drawer) setDrawer("");
      else $("chats").querySelector("[aria-current]")?.focus();
    };
    return button;
  });
  $("chats").replaceChildren(...(rows.length ? rows : [make("p", "hint", query ? "No matching conversations." : "No conversations yet.")]));
}

$("historySearch").oninput = renderChats;

function copyButton(label, value) {
  const button = make("button", "", label);
  button.type = "button";
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy unavailable";
    }
    setTimeout(() => { button.textContent = label; }, 1600);
  };
  return button;
}

function appendInline(parent, text) {
  for (const span of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)) {
    if (span.startsWith("`") && span.endsWith("`") && span.length > 2) {
      parent.append(make("code", "", span.slice(1, -1)));
    } else if (span.startsWith("**") && span.endsWith("**") && span.length > 4) {
      parent.append(make("strong", "", span.slice(2, -2)));
    } else parent.append(document.createTextNode(span));
  }
}

function appendProse(body, text) {
  let list = null;
  let paragraph = null;
  for (const line of text.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    const item = line.match(/^\s*(?:(\d+)\.|[-*])\s+(.+)$/);
    if (!item) list = null;
    if (heading || item || !line.trim()) paragraph = null;
    if (heading) {
      const title = make("h3");
      appendInline(title, heading[1]);
      body.append(title);
    } else if (item) {
      const tag = item[1] ? "OL" : "UL";
      if (list?.tagName !== tag) {
        list = make(tag);
        if (item[1]) list.start = Number(item[1]);
        body.append(list);
      }
      const entry = make("li");
      appendInline(entry, item[2]);
      list.append(entry);
    } else if (line.trim()) {
      if (!paragraph) {
        paragraph = make("p");
        body.append(paragraph);
      } else paragraph.append("\n");
      appendInline(paragraph, line);
    }
  }
}

function renderMessage(message) {
  const assistant = message.role === "assistant";
  const article = make("article", "message " + (assistant ? "assistant" : "user"));
  const label = make("p", "message-label", assistant ? "Orion" : "You");
  if (assistant) {
    const mark = make("img");
    mark.src = "/orion.svg";
    mark.alt = "";
    label.prepend(mark);
  }
  article.append(label);
  const body = make("div", "message-body");
  article.append(body);
  if (!assistant) {
    body.textContent = message.content;
    return article;
  }
  const sections = message.content.replaceAll("\r\n", "\n").split(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*(?:\n|$)/gm);
  for (let index = 0; index < sections.length; index += 3) {
    appendProse(body, sections[index]);
    if (index + 2 >= sections.length) continue;
    const code = sections[index + 2].replace(/\n$/, "");
    const block = make("div", "code-block");
    const title = make("div", "code-title");
    title.append(make("span", "", sections[index + 1].trim() || "Code"), copyButton("Copy code", code));
    const pre = make("pre");
    pre.append(make("code", "", code));
    block.append(title, pre);
    body.append(block);
  }
  const actions = make("div", "message-actions");
  actions.append(copyButton("Copy reply", message.content));
  article.append(actions);
  return article;
}

function render(forceBottom = false) {
  renderChats();
  const chat = activeChat();
  const viewport = $("chat");
  const oldScroll = viewport.scrollTop;
  const nearBottom = viewport.scrollHeight - oldScroll - viewport.clientHeight < 96;
  const changedChat = renderedChat !== chat;
  renderedChat = chat;
  const messages = chat?.messages || [];
  $("welcome").hidden = Boolean(messages.length);
  $("retryBtn").hidden = busy || !failures.has(current);
  $("messages").replaceChildren(...messages.map(renderMessage));
  if (busy && chat?.status === "Working…") {
    const indicator = make("div", "work-indicator");
    indicator.append(make("span", "working-orb"), make("span", "", "Orion is working…"));
    $("messages").append(indicator);
  }
  viewport.scrollTop = forceBottom || changedChat || nearBottom ? viewport.scrollHeight : oldScroll;
  $("events").replaceChildren(...(chat?.events || []).map(({tool, args, result}) =>
    make("li", "", [tool.replaceAll("_", " "), args?.path, result?.error].filter(Boolean).join(" · "))
  ));
  $("agentStatus").textContent = chat?.status || "Ready for a task";
  const changes = chat?.changes || [];
  const checks = new Map((chat?.checks || []).map(check => [check.path, check]));
  $("agentChanges").replaceChildren(...changes.map(change => {
    const panel = make("details", "card");
    const check = checks.get(change.path);
    panel.append(make("summary", "", change.status + " · " + change.path));
    if (check) {
      const status = check.passed === null ? "Skipped" : check.passed ? "Passed" : "Failed";
      panel.append(make("p", "hint", status + " · " + check.check + (check.error ? ": " + check.error : "")));
    }
    if (change.diff) panel.append(make("pre", "", change.diff + (change.truncated ? "\n… diff truncated" : "")));
    return panel;
  }));
}

function startChat() {
  const chat = {id: crypto.randomUUID(), title: "New conversation", messages: []};
  current = chat.id;
  chats.unshift(chat);
  save("current", current);
  save("chats", chats);
  return chat;
}

function newConversation() {
  if (!activeChat() || activeChat().messages.length) startChat();
  setStatus("notice");
  render();
  if (drawer) setDrawer("");
  else promptInput.focus();
}
$("newChat").onclick = newConversation;
$("quickChat").onclick = newConversation;

document.querySelectorAll("[data-tab]").forEach(button => {
  button.onclick = () => {
    for (const tab of document.querySelectorAll("[data-tab]")) {
      const selected = tab === button;
      tab.setAttribute("aria-pressed", selected);
      $(tab.dataset.tab + "Tab").hidden = !selected;
    }
    setStatus("panelNotice");
    if (button.dataset.tab === "files" || button.dataset.tab === "agent") refreshFiles();
  };
});

async function refreshAccount() {
  try {
    const response = await fetch("/api/account", {cache: "no-store"});
    if (!response.ok) throw new Error();
    const account = await response.json();
    if (!account.login) { location.replace("/"); return; }
    $("codespaceBackup").hidden = !account.storage || !account.login;
    $("githubSignIn").hidden = !account.enabled || Boolean(account.login);
    $("githubSignOut").hidden = !account.login;
    $("githubStatus").textContent = account.login ? "Signed in as @" + account.login :
      account.enabled ? "Connect your GitHub account." : "GitHub sign-in requires server setup.";
  } catch {
    $("githubStatus").textContent = "Could not check GitHub sign-in.";
  }
}

$("githubSignOut").onclick = async () => {
  try {
    const response = await fetch("/auth/logout", {method: "POST", headers: {"X-Orion-Action": "logout"}});
    if (!response.ok) throw new Error();
    location.replace("/");
  } catch {
    $("githubStatus").textContent = "Could not sign out. Try again.";
  }
};

function settings() {
  refreshAccount();
  $("keyInput").value = key;
  $("workspaceName").value = load("name", "My workspace");
  $("settingsModal").showModal();
}
$("settingsBtn").onclick = settings;
$("cancelSettings").onclick = () => $("settingsModal").close();
$("settingsForm").onsubmit = event => {
  event.preventDefault();
  const name = $("workspaceName").value.trim() || "My workspace";
  key = $("keyInput").value.trim();
  save("key", key);
  save("name", name);
  $("projectTitle").textContent = name;
  $("settingsModal").close();
};

$("profile").onchange = () => save("profile", $("profile").value);
function syncMode() {
  const mode = $("mode").value;
  $("agentBadge").hidden = mode === "chat";
  $("agentBadge").textContent = mode === "plan" ? "Plan" : "Agent";
  $("composerTools").classList.toggle("agent-selected", mode !== "chat");
}
$("mode").onchange = () => {
  save("mode", $("mode").value);
  syncMode();
  if (mobile.matches) {
    toggleComposerTools(false);
    $("composerTools").focus();
  }
};
syncMode();

document.querySelectorAll("[data-prompt]").forEach(button => {
  button.onclick = () => {
    promptInput.value = button.dataset.prompt;
    updatePrompt();
    promptInput.focus();
  };
});
promptInput.oninput = updatePrompt;
promptInput.onkeydown = event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !matchMedia("(pointer: coarse)").matches) {
    event.preventDefault();
    if (!$("sendBtn").disabled) $("composer").requestSubmit();
  }
};

async function api(url, data) {
  const response = await fetch(url, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({...data, workspace: token})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.error) {
    throw new Error(result?.error || "Request failed. Try again.");
  }
  return result;
}
const work = (action, args) => api("/api/workspace", {action, args});

function renderFiles() {
  const filter = $("fileSearch").value.trim().toLowerCase();
  const buttons = knownFiles.filter(path => path.toLowerCase().includes(filter)).map(path => {
    const button = make("button", "quiet", path);
    button.onclick = () => openFile(path);
    if (path === selectedFile) button.setAttribute("aria-current", "true");
    return button;
  });
  const empty = filter ? "No matching files." : "Your project has no files yet.";
  $("fileList").replaceChildren(...(buttons.length ? buttons : [make("p", "hint", empty)]));
}

$("fileSearch").oninput = renderFiles;

async function refreshFiles() {
  try {
    const {files, can_undo} = await work("list_files");
    knownFiles = files;
    $("undoAgent").hidden = !can_undo;
    if (selectedFile && !files.includes(selectedFile)) {
      selectedFile = "";
      $("fileForm").hidden = true;
    }
    renderFiles();
  } catch (error) {
    setStatus("panelNotice", error.message);
  }
}

$("undoAgent").onclick = async () => {
  if (busy) {
    setStatus("panelNotice", "Wait for the current agent run to finish.");
    return;
  }
  const button = $("undoAgent");
  button.disabled = true;
  try {
    const {restored} = await work("undo_agent");
    await refreshFiles();
    if (restored.includes(selectedFile) && $("fileContent").value === savedFileContent) await openFile(selectedFile);
    setStatus("panelNotice", "Undid agent edits to " + restored.length + (restored.length === 1 ? " file." : " files."));
  } catch (error) {
    setStatus("panelNotice", error.message);
  } finally {
    button.disabled = false;
  }
};

async function openFile(path) {
  const read = ++fileRead;
  try {
    const {content} = await work("read_file", {path});
    if (read !== fileRead) return;
    selectedFile = path;
    savedFileContent = content;
    $("fileName").textContent = path;
    $("fileContent").value = content;
    $("fileForm").hidden = false;
    for (const button of $("fileList").children) {
      button.removeAttribute("aria-current");
      if (button.textContent === path) button.setAttribute("aria-current", "true");
    }
    setStatus("panelNotice");
  } catch (error) {
    if (read === fileRead) setStatus("panelNotice", error.message);
  }
}

$("importProjectFile").onclick = () => $("projectFileInput").click();
$("projectFileInput").onchange = async () => {
  const files = [...$("projectFileInput").files];
  $("projectFileInput").value = "";
  if (!files.length) return;
  const button = $("importProjectFile");
  button.disabled = true;
  try {
    if (files.length > 80 || files.reduce((total, file) => total + file.size, 0) > 200000) {
      throw new Error("Choose up to 80 text files totaling 200 KB per batch.");
    }
    const entries = await Promise.all(files.map(async file => {
      const content = await file.text();
      if (content.includes("\0")) throw new Error("Choose text files only.");
      return [file.name, content];
    }));
    const incoming = Object.fromEntries(entries);
    if (Object.keys(incoming).length !== entries.length) throw new Error("Two selected files have the same name.");
    const {imported} = await work("import_files", {files: incoming});
    $("fileSearch").value = "";
    await refreshFiles();
    await openFile(imported[0]);
    setStatus("panelNotice", imported.length === 1 ? "Imported " + imported[0] : "Imported " + imported.length + " files.");
  } catch (error) {
    setStatus("panelNotice", error.message);
  } finally {
    button.disabled = false;
  }
};
$("downloadProjectFile").onclick = () => {
  if (!selectedFile) return;
  const url = URL.createObjectURL(new Blob([$("fileContent").value], {type: "text/plain;charset=utf-8"}));
  const link = make("a");
  link.href = url;
  link.download = selectedFile.split("/").pop();
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

$("fileForm").onsubmit = async event => {
  event.preventDefault();
  const path = selectedFile;
  const content = $("fileContent").value;
  const button = event.submitter;
  button.disabled = true;
  try {
    await work("write_file", {path, content, expected_content: savedFileContent});
    if (selectedFile === path) savedFileContent = content;
    setStatus("panelNotice", "Saved " + path);
  } catch (error) {
    setStatus("panelNotice", error.message);
  } finally {
    button.disabled = false;
  }
};

$("addFile").onclick = () => {
  $("newFileForm").reset();
  setStatus("fileError");
  $("newFileModal").showModal();
};
$("cancelFile").onclick = () => $("newFileModal").close();
$("newFileForm").onsubmit = async event => {
  event.preventDefault();
  const path = $("newFilePath").value.trim();
  const button = event.submitter;
  button.disabled = true;
  try {
    if (!path) throw new Error("Enter a project path.");
    if (knownFiles.includes(path)) throw new Error("That file already exists.");
    await work("write_file", {path, content: "", create_only: true});
    $("newFileModal").close();
    await refreshFiles();
    await openFile(path);
  } catch (error) {
    setStatus("fileError", error.message);
  } finally {
    button.disabled = false;
  }
};

$("clearTerminal").onclick = () => {
  $("terminalOutput").textContent = "";
  $("command").focus();
};
$("loadCodespaces").onclick = async () => {
  const button = $("loadCodespaces");
  button.disabled = true;
  $("codespaceList").replaceChildren();
  try {
    let page = 1;
    let more;
    do {
      const response = await fetch("/api/codespaces?page=" + page, {cache: "no-store"});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      for (const item of result.codespaces) {
        const link = make("a", "quiet", item.label + " ↗");
        link.href = "https://" + item.name + ".github.dev";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        $("codespaceList").append(link);
      }
      more = result.more && ++page <= 20;
    } while (more);
    setStatus("codespaceStatus", $("codespaceList").children.length ? "" : "No Codespaces found.");
  } catch (error) {
    setStatus("codespaceStatus", error.message || "Could not load Codespaces.");
  } finally {
    button.disabled = false;
  }
};

async function backupAction(action, snapshot) {
  if (busy) {
    setStatus("backupStatus", "Wait for Orion to finish its current reply.");
    return;
  }
  const buttons = ["downloadBackup", "uploadBackup", "saveBackup", "restoreBackup"].map($);
  for (const button of buttons) button.disabled = true;
  try {
    const data = action === "load" ? {} : action === "import" ? {snapshot} : {
      chats, current,
      settings: {name: load("name", "My workspace"), profile: $("profile").value, mode: $("mode").value}
    };
    const result = await api("/api/backup/" + action, data);
    if (action === "export") {
      const url = URL.createObjectURL(new Blob([JSON.stringify(result)], {type: "application/json"}));
      const link = make("a");
      link.href = url;
      link.download = "orion-backup.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } else if (action !== "save") {
      chats.splice(0, chats.length, ...result.chats);
      failures.clear();
      current = result.current;
      save("chats", chats);
      save("current", current);
      for (const [name, value] of Object.entries(result.settings)) save(name, value);
      $("projectTitle").textContent = result.settings.name;
      $("workspaceName").value = result.settings.name;
      $("profile").value = result.settings.profile;
      $("mode").value = result.settings.mode;
      syncMode();
      selectedFile = "";
      $("fileForm").hidden = true;
      await refreshFiles();
      render(true);
    }
    setStatus("backupStatus", {export: "Backup exported.", import: "Backup imported.",
      save: "Saved inside the Codespace.", load: "Codespace backup restored."}[action]);
  } catch (error) {
    setStatus("backupStatus", error.message || "Could not complete backup action.");
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}
$("downloadBackup").onclick = () => backupAction("export");
$("saveBackup").onclick = () => {
  if (confirm("Save this workspace and replace any previous Codespace backup?")) backupAction("save");
};
$("restoreBackup").onclick = () => {
  if (confirm("Replace the current chats, preferences, and files with the Codespace backup?")) backupAction("load");
};
$("uploadBackup").onclick = () => $("backupFile").click();
$("backupFile").onchange = async () => {
  const file = $("backupFile").files[0];
  $("backupFile").value = "";
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error("Backup exceeds 20 MB.");
    const snapshot = JSON.parse(await file.text());
    if (snapshot?.version !== 1) throw new Error("Unsupported Orion backup version.");
    if (confirm("Replace the current chats, preferences, and files with this backup?")) await backupAction("import", snapshot);
  } catch (error) {
    setStatus("backupStatus", error.message || "Invalid backup.");
  }
};

$("codespaceName").value = load("codespace", "");
$("codespaceForm").onsubmit = event => {
  event.preventDefault();
  const name = $("codespaceName").value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(name)) return;
  save("codespace", name);
  window.open("https://" + name + ".github.dev", "_blank", "noopener,noreferrer");
};

$("terminalForm").onsubmit = async event => {
  event.preventDefault();
  const input = $("command");
  const command = input.value.trim();
  if (!command) return;
  const button = event.submitter;
  button.disabled = true;
  const output = $("terminalOutput");
  let result;
  try {
    if (command === "clear") output.textContent = "";
    else if (command === "help") result = "ls   pwd   cat <file>   python -m py_compile <file>   clear";
    else {
      const response = await work("run_command", {command});
      result = response.stdout + (response.exit_code ? "\nExited with code " + response.exit_code : "");
    }
    if (input.value === command) input.value = "";
  } catch (error) {
    result = error.message;
  } finally {
    if (command !== "clear") output.textContent = (output.textContent + "\n\norion $ " + command + "\n" + result).slice(-30000);
    output.scrollTop = output.scrollHeight;
    button.disabled = false;
  }
};

$("composer").onsubmit = event => {
  event.preventDefault();
  sendMessage(promptInput.value.trim());
};
$("retryBtn").onclick = () => {
  const failed = failures.get(current);
  if (failed) sendMessage(failed.content, failed);
};

async function sendMessage(content, retry) {
  if (!content || busy) return;
  if (!key) {
    settings();
    return;
  }
  const chat = activeChat() || startChat();
  const first = !chat.messages.length;
  if (first) chat.title = content.replace(/\s+/g, " ").slice(0, 60);
  const profile = retry?.profile || $("profile").value;
  const mode = retry?.mode || $("mode").value;
  const message = {role: "user", content};
  failures.delete(chat.id);
  chat.messages.push(message);
  chat.status = "Working…";
  if (!retry) promptInput.value = "";
  busy = true;
  toggleComposerTools(false);
  if (mobile.matches) promptInput.blur();
  updatePrompt();
  setStatus("notice");
  save("chats", chats);
  render(true);
  try {
    const result = await api("/api/chat", {
      api_key: key, profile, mode, messages: chat.messages
    });
    chat.messages.push({role: "assistant", content: result.answer || "Task finished."});
    chat.events = result.events || [];
    chat.changes = result.changes || [];
    chat.checks = result.checks || [];
    chat.status = result.applied === false ? "Changes blocked by a failed static check" : "Response complete";
    setStatus("notice", result.applied === false ? "Changes were discarded. Open Workspace → Agent to see the failed check." : "");
    if (mode === "agent") {
      await refreshFiles();
      if (result.applied && selectedFile && $("fileContent").value === savedFileContent &&
          chat.changes.some(change => change.path === selectedFile)) await openFile(selectedFile);
    }
  } catch (error) {
    chat.messages.pop();
    chat.status = "Request failed";
    failures.set(chat.id, {content, profile, mode});
    if (activeChat() === chat) setStatus("notice", error.message);
  } finally {
    busy = false;
    updatePrompt();
    save("chats", chats);
    render();
  }
};

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition;
$("micBtn").onclick = () => {
  if (!Speech) {
    setStatus("notice", "Voice input is unavailable in this browser. You can use your keyboard’s dictation instead.");
    return;
  }
  if (recognition) {
    recognition.stop();
    return;
  }
  recognition = new Speech();
  recognition.lang = navigator.language || "en-GB";
  recognition.onresult = event => {
    const text = event.results[0][0].transcript;
    promptInput.value += (promptInput.value ? " " : "") + text;
    updatePrompt();
  };
  recognition.onerror = event => setStatus("notice", "Voice input: " + event.error.replaceAll("-", " ") + ".");
  recognition.onend = () => {
    recognition = undefined;
    $("micBtn").setAttribute("aria-pressed", "false");
    if ($("notice").textContent === "Listening…") setStatus("notice");
  };
  try {
    recognition.start();
    $("micBtn").setAttribute("aria-pressed", "true");
    setStatus("notice", "Listening…");
  } catch {
    recognition = undefined;
    setStatus("notice", "Voice input could not start.");
  }
};

$("exportBtn").onclick = async () => {
  $("exportBtn").disabled = true;
  try {
    const response = await fetch("/api/export", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({workspace: token})
    });
    if (!response.ok) throw new Error("Could not export the project.");
    const url = URL.createObjectURL(await response.blob());
    const link = make("a");
    link.href = url;
    link.download = "orion-project.zip";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (error) {
    if (drawer) setDrawer("");
    setStatus("notice", error.message);
  } finally {
    $("exportBtn").disabled = false;
  }
};

$("entryScreen").hidden = true;
$("app").hidden = false;
render();
updatePrompt();

if (justConnected) {
  toggleWorkspaceIfClosed();
  document.querySelector('[data-tab="terminal"]').click();
  $("loadCodespaces").click();
}

function toggleWorkspaceIfClosed() {
  if (mobile.matches || !workspaceOpen) toggleWorkspace();
}
}

openOrion();
