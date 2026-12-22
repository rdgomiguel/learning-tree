import { renderMarkdown, escapeHtml } from "./markdown.js";

// ---------- Estado (salvo no localStorage) ----------
const STORE_KEY = "learning-tree:v1";
const state = load();
let currentId = null;
const pending = new Map(); // id -> AbortController das gerações em andamento

function load() {
  try {
    // Lê também a chave antiga, de quando o app se chamava Drill Down.
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || localStorage.getItem("drill-down:v1"));
    if (s && s.nodes) {
      // Gerações que estavam em andamento quando a página fechou foram perdidas.
      for (const n of Object.values(s.nodes)) {
        if (n.status === "loading") Object.assign(n, { status: "error", error: "Geração interrompida. Tente de novo." });
      }
      return { model: "sonnet", web: true, ...s };
    }
  } catch {}
  return { nodes: {}, roots: [], model: "sonnet", web: true };
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(state)), 150);
}

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const node = (id) => state.nodes[id];
const ancestors = (id) => {
  const list = [];
  for (let n = node(id); n; n = node(n.parentId)) list.unshift(n);
  return list;
};
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const findChild = (parent, title) => parent.children.map(node).find((c) => c && norm(c.title) === norm(title));

// ---------- Criação de páginas e chamada ao Claude ----------
function createNode({ parentId = null, title, excerpt = "", passage = "", passageIsCode = false, asked = false }) {
  const n = { id: uid(), parentId, title, excerpt, passage, passageIsCode, asked, markdown: "", status: "loading", children: [], scrollY: 0, createdAt: Date.now() };
  state.nodes[n.id] = n;
  if (parentId) node(parentId).children.push(n.id);
  else state.roots.unshift(n.id);
  save();
  generate(n.id);
  return n;
}

async function generate(id) {
  const n = node(id);
  Object.assign(n, { markdown: "", status: "loading", error: null, statusText: "" });
  pending.get(id)?.abort();
  const ctrl = new AbortController();
  pending.set(id, ctrl);
  refresh(id);

  const trail = ancestors(id).map((a) => a.title);
  const body = { question: n.title, path: n.parentId ? trail : [], excerpt: n.excerpt, passage: n.passage || "", passageIsCode: !!n.passageIsCode, asked: !!n.asked, model: state.model, web: state.web !== false };

  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(await res.text());
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let sep;
      while ((sep = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const event = raw.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] || "{}");
        if (event === "delta") {
          n.markdown += data.text;
          n.statusText = "";
          refresh(id);
        } else if (event === "status") {
          if (data.reset) n.markdown = "";
          n.statusText = data.text;
          refresh(id);
        } else if (event === "done") {
          if (data.text) n.markdown = data.text;
          n.status = "done";
          n.statusText = "";
        } else if (event === "error") {
          throw new Error(data.message);
        }
      }
    }
    if (n.status !== "done") throw new Error("A conexão terminou antes da resposta completa.");
  } catch (err) {
    if (err.name === "AbortError") return;
    Object.assign(n, { status: "error", error: err.message || String(err) });
  } finally {
    if (pending.get(id) === ctrl) pending.delete(id);
    save();
    refresh(id, true);
  }
}

// Re-renderiza no máximo uma vez por frame enquanto o texto chega.
let frame = null;
function refresh(id, force = false) {
  const affectsView = id === currentId || ancestors(currentId || "").some((a) => a.id === id);
  if (force) { renderTree(); if (affectsView) renderView(); return; }
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    renderTree();
    if (id === currentId) renderView();
  });
}

// ---------- Roteamento por hash (botões voltar/avançar do navegador funcionam) ----------
const main = document.getElementById("main");
const view = document.getElementById("view");

function route() {
  hideDrill();
  const m = location.hash.match(/^#\/n\/(\w+)/);
  currentId = m && node(m[1]) ? m[1] : null;
  renderTree();
  renderView();
  const n = node(currentId);
  main.scrollTop = n ? n.scrollY || 0 : 0;
  document.title = n ? `${n.title} · Learning Tree` : "Learning Tree";
}
window.addEventListener("hashchange", route);
const go = (id) => (location.hash = id ? `#/n/${id}` : "#/");

// Guarda onde você parou de ler em cada página.
main.addEventListener("scroll", () => {
  const n = node(currentId);
  if (n) { n.scrollY = main.scrollTop; save(); }
}, { passive: true });

// ---------- Telas ----------
function renderView() {
  view.innerHTML = currentId ? pageHtml(node(currentId)) : homeHtml();
}

function homeHtml() {
  const topics = state.roots.map(node).filter(Boolean);
  return `
    <section class="home">
      <h1>O que você quer entender hoje?</h1>
      <p class="lead">Pergunte qualquer coisa. Clique nos <span class="concept demo">conceitos destacados</span> ou selecione qualquer trecho para abrir uma página só sobre ele, e volte quando quiser.</p>
      <form id="ask-form" class="ask">
        <textarea id="ask-input" rows="3" placeholder="Ex.: Como funciona o protocolo TCP?" required></textarea>
        <button type="submit" class="primary">Explicar</button>
      </form>
      ${topics.length ? `<h2>Seus estudos</h2><ul class="topics">${topics.map((t) => `
        <li>
          <a href="#/n/${t.id}">${escapeHtml(t.title)}</a>
          <span class="meta">${countNodes(t.id)} página(s) · ${new Date(t.createdAt).toLocaleDateString("pt-BR")}</span>
          <button class="link-btn danger" data-delete="${t.id}">Excluir</button>
        </li>`).join("")}</ul>` : ""}
    </section>`;
}

const countNodes = (id) => 1 + node(id).children.reduce((s, c) => s + (node(c) ? countNodes(c) : 0), 0);

function pageHtml(n) {
  const trail = ancestors(n.id);
  const crumbs = trail
    .map((a, i) => (i === trail.length - 1 ? `<span>${escapeHtml(a.title)}</span>` : `<a href="#/n/${a.id}">${escapeHtml(a.title)}</a>`))
    .join('<span class="sep">›</span>');
  const parent = node(n.parentId);

  const conceptHtml = (term) => {
    const child = findChild(n, term);
    const cls = child ? "concept visited" : "concept";
    const title = child ? "Você já abriu este conceito" : "Aprofundar neste conceito";
    return `<button class="${cls}" data-term="${escapeHtml(term)}" title="${title}">${escapeHtml(term)}</button>`;
  };

  let body;
  if (n.status === "error" && !n.markdown) body = "";
  else if (!n.markdown) body = `<div class="thinking"><span></span><span></span><span></span>${n.statusText ? `<em>${escapeHtml(n.statusText)}</em>` : ""}</div>`;
  else body = renderMarkdown(n.markdown, { concept: conceptHtml });

  const children = n.children.map(node).filter(Boolean);
  return `
    <article class="page ${n.status}">
      <nav class="crumbs">${crumbs}</nav>
      ${parent ? `<a class="back" href="#/n/${parent.id}">← Voltar para “${escapeHtml(parent.title)}”</a>` : ""}
      <h1>${escapeHtml(n.title)}</h1>
      ${n.passage ? `<div class="excerpt passage"><span>${n.asked ? (n.passageIsCode ? "Sobre este código" : "Sobre este trecho") : n.passageIsCode ? "Código selecionado" : "Trecho selecionado"}:</span>${n.passageIsCode ? `<pre><code>${escapeHtml(n.passage)}</code></pre>` : `<p>${escapeHtml(n.passage)}</p>`}</div>` : n.excerpt ? `<blockquote class="excerpt"><span>Você travou aqui:</span> ${escapeHtml(n.excerpt)}</blockquote>` : ""}
      <div class="content" id="content">${body}</div>
      ${n.status === "error" ? `<div class="error">⚠️ ${escapeHtml(n.error || "Erro")} <button class="link-btn" data-retry>Tentar de novo</button></div>` : ""}
      ${n.status === "done" ? `
        <form id="follow-form" class="ask follow">
          <input id="follow-input" placeholder="Ainda com dúvida? Pergunte algo sobre esta página…" autocomplete="off">
          <button type="submit">Aprofundar</button>
        </form>` : ""}
      ${children.length ? `
        <section class="children">
          <h2>Você já se aprofundou em</h2>
          <ul>${children.map((c) => `<li><a href="#/n/${c.id}">${escapeHtml(c.title)}</a>${c.status === "loading" ? ' <span class="dot"></span>' : ""}</li>`).join("")}</ul>
        </section>` : ""}
      <footer class="page-actions">
        ${n.status !== "loading" ? `<button class="link-btn" data-retry>↻ Gerar de novo</button>` : `<button class="link-btn" data-stop>■ Parar</button>`}
        <button class="link-btn danger" data-delete="${n.id}">Excluir esta página${n.children.length ? " e as de baixo" : ""}</button>
      </footer>
    </article>`;
}

// ---------- Árvore lateral ----------
const treeEl = document.getElementById("tree");
function renderTree() {
  const open = new Set(ancestors(currentId || "").map((a) => a.id));
  const item = (n) => {
    const kids = n.children.map(node).filter(Boolean);
    const isOpen = open.has(n.id) || n.expanded;
    return `<li>
      <div class="row ${n.id === currentId ? "current" : ""}">
        ${kids.length ? `<button class="twisty" data-toggle="${n.id}" aria-label="Expandir">${isOpen ? "▾" : "▸"}</button>` : '<span class="twisty"></span>'}
        <a href="#/n/${n.id}">${escapeHtml(n.title)}</a>
        ${n.status === "loading" ? '<span class="dot"></span>' : ""}
      </div>
      ${kids.length && isOpen ? `<ul>${kids.map(item).join("")}</ul>` : ""}
    </li>`;
  };
  const roots = state.roots.map(node).filter(Boolean);
  treeEl.innerHTML = roots.length
    ? `<ul>${roots.map(item).join("")}</ul>`
    : `<p class="empty">Seus estudos aparecem aqui.</p>`;
}

treeEl.addEventListener("click", (e) => {
  const t = e.target.closest("[data-toggle]");
  if (!t) return;
  const n = node(t.dataset.toggle);
  n.expanded = !(n.expanded || ancestors(currentId || "").some((a) => a.id === n.id));
  save();
  renderTree();
});

// ---------- Ações da página ----------
// Seleções longas não são um conceito: viram um "trecho" para explicar em termos simples.
const PASSAGE_MIN = 90;
const SELECTION_MAX = 3000;

function drillPassage(raw, excerpt, isCode) {
  const parent = node(currentId);
  if (!parent) return;
  // Mantém as quebras de linha: em código elas fazem parte do significado.
  const passage = raw.slice(0, SELECTION_MAX);
  const flat = passage.replace(/\s+/g, " ").trim();
  const short = flat.length > 70 ? flat.slice(0, 70).replace(/\s+\S*$/, "") + "…" : flat;
  const title = isCode ? `Código: “${short}”` : `Trecho: “${short}”`;
  const existing = parent.children.map(node).find((c) => c && c.passage === passage);
  const n = existing || createNode({ parentId: parent.id, title, excerpt: isCode || excerpt === flat ? "" : excerpt, passage, passageIsCode: isCode });
  go(n.id);
}

// A seleção está dentro de (ou contém) um bloco de código?
function selectionTouchesCode(range, content) {
  const anc = range.commonAncestorContainer;
  const el = anc.nodeType === 1 ? anc : anc.parentElement;
  return !!el.closest("pre") || [...content.querySelectorAll("pre")].some((pre) => range.intersectsNode(pre));
}

function drill(title, excerpt) {
  const parent = node(currentId);
  title = title.replace(/\s+/g, " ").trim().replace(/^[\s"“”'([]+|[\s.,;:!?"“”')\]]+$/g, "").slice(0, 160);
  if (!title || !parent) return;
  const existing = findChild(parent, title);
  go((existing || createNode({ parentId: parent.id, title, excerpt })).id);
}

// Trecho onde o leitor travou: o parágrafo/item que contém o conceito.
const excerptOf = (el) => {
  const block = el.closest("p, li, td, blockquote, h2, h3, h4, h5, h6") || el;
  const text = block.textContent.replace(/\s+/g, " ").trim();
  return text.length > 600 ? text.slice(0, 600) + "…" : text;
};

view.addEventListener("click", (e) => {
  const concept = e.target.closest(".concept[data-term]");
  if (concept) return drill(concept.dataset.term, excerptOf(concept));

  if (e.target.closest("[data-retry]")) return generate(currentId);
  if (e.target.closest("[data-stop]")) {
    pending.get(currentId)?.abort();
    const n = node(currentId);
    Object.assign(n, { status: n.markdown ? "done" : "error", error: "Geração interrompida." });
    save();
    return refresh(currentId, true);
  }
  const del = e.target.closest("[data-delete]");
  if (del) {
    const n = node(del.dataset.delete);
    const count = countNodes(n.id);
    if (!confirm(`Excluir “${n.title}”${count > 1 ? ` e mais ${count - 1} página(s) abaixo dela` : ""}?`)) return;
    removeNode(n.id);
    if (currentId === n.id || !node(currentId)) go(n.parentId);
    else { renderView(); renderTree(); }
  }
});

function removeNode(id) {
  const n = node(id);
  if (!n) return;
  n.children.forEach(removeNode);
  pending.get(id)?.abort();
  delete state.nodes[id];
  if (n.parentId && node(n.parentId)) node(n.parentId).children = node(n.parentId).children.filter((c) => c !== id);
  state.roots = state.roots.filter((r) => r !== id);
  save();
}

view.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "ask-form") {
    const q = document.getElementById("ask-input").value.trim();
    if (q) go(createNode({ title: q }).id);
  } else if (e.target.id === "follow-form") {
    const q = document.getElementById("follow-input").value.trim();
    if (q) drill(q, "");
  }
});

view.addEventListener("keydown", (e) => {
  if (e.target.id === "ask-input" && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});

// ---------- Selecionar texto → menu "Aprofundar" / "Perguntar" ----------
const selMenu = document.getElementById("sel-menu");
const selActions = selMenu.querySelector(".sel-actions");
const askForm = document.getElementById("sel-ask-form");
const askInput = document.getElementById("sel-ask-input");
let selected = null;
let asking = false; // com a caixa de pergunta aberta, a seleção some (o foco vai para o campo)

function hideDrill() {
  selMenu.hidden = true;
  askForm.hidden = true;
  selActions.hidden = false;
  asking = false;
  selected = null;
}

function placeMenu(rect, width) {
  selMenu.style.top = `${Math.min(rect.bottom + 8, innerHeight - 60)}px`;
  selMenu.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, innerWidth - width - 8))}px`;
}

document.addEventListener("selectionchange", () => {
  if (asking) return;
  const sel = getSelection();
  const content = document.getElementById("content");
  const raw = sel.toString().replace(/^\s*\n|\s+$/g, "");
  const text = raw.replace(/\s+/g, " ").trim();
  if (!content || sel.isCollapsed || !text || text.length > SELECTION_MAX || !content.contains(sel.anchorNode) || node(currentId)?.status === "loading") {
    return hideDrill();
  }
  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  selected = { text, raw, rect, isCode: selectionTouchesCode(range, content), excerpt: excerptOf(anchorEl) };
  placeMenu(rect, 230);
  selMenu.hidden = false;
});

// Clicar nos botões não pode desfazer a seleção.
selActions.addEventListener("mousedown", (e) => e.preventDefault());

document.getElementById("sel-drill").addEventListener("click", () => {
  if (!selected) return;
  const { text, raw, isCode, excerpt } = selected;
  getSelection().removeAllRanges();
  hideDrill();
  if (text.length >= PASSAGE_MIN || (isCode && raw.includes("\n"))) drillPassage(raw, excerpt, isCode);
  else drill(text, excerpt);
});

document.getElementById("sel-ask").addEventListener("click", () => {
  if (!selected) return;
  asking = true;
  const quote = selected.text.length > 140 ? selected.text.slice(0, 140) + "…" : selected.text;
  document.getElementById("sel-quote").textContent = `“${quote}”`;
  selActions.hidden = true;
  askForm.hidden = false;
  askInput.value = "";
  placeMenu(selected.rect, 420);
  askInput.focus();
});

document.getElementById("sel-cancel").addEventListener("click", hideDrill);
askInput.addEventListener("keydown", (e) => { if (e.key === "Escape") hideDrill(); });

askForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const question = askInput.value.trim();
  if (!question || !selected) return askInput.focus();
  const { raw, text, isCode, excerpt } = selected;
  hideDrill();
  askAbout(question, raw, text, excerpt, isCode);
});

// Pergunta livre sobre um trecho: vira uma página filha com o trecho citado no topo.
function askAbout(question, raw, flat, excerpt, isCode) {
  const parent = node(currentId);
  if (!parent) return;
  const passage = raw.slice(0, SELECTION_MAX);
  const existing = parent.children.map(node).find((c) => c && c.asked && c.passage === passage && norm(c.title) === norm(question));
  const n = existing || createNode({
    parentId: parent.id,
    title: question.slice(0, 300),
    excerpt: isCode || excerpt === flat ? "" : excerpt,
    passage,
    passageIsCode: isCode,
    asked: true,
  });
  go(n.id);
}

main.addEventListener("scroll", () => { if (!asking) hideDrill(); }, { passive: true });

// ---------- Barra lateral, modelo, exportar/importar ----------
const modelSel = document.getElementById("model");
modelSel.value = state.model;
modelSel.addEventListener("change", () => { state.model = modelSel.value; save(); });

const webBox = document.getElementById("web");
webBox.checked = state.web !== false;
webBox.addEventListener("change", () => { state.web = webBox.checked; save(); });

const setSide = (hidden) => {
  document.body.classList.toggle("side-hidden", hidden);
  document.getElementById("show-side").hidden = !hidden;
  localStorage.setItem("learning-tree:side-hidden", hidden ? "1" : "");
};
document.getElementById("toggle-side").onclick = () => setSide(true);
document.getElementById("show-side").onclick = () => setSide(false);
setSide(!!localStorage.getItem("learning-tree:side-hidden"));

document.getElementById("export").onclick = () => {
  const blob = new Blob([JSON.stringify({ nodes: state.nodes, roots: state.roots }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(blob),
    download: `learning-tree-${new Date().toISOString().slice(0, 10)}.json`,
  });
  a.click();
  URL.revokeObjectURL(a.href);
};

document.getElementById("import").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.nodes || !Array.isArray(data.roots)) throw new Error("Arquivo não parece ser um export do Learning Tree.");
    for (const [id, n] of Object.entries(data.nodes)) {
      if (n.status === "loading") n.status = "error";
      state.nodes[id] = n;
    }
    state.roots = [...new Set([...data.roots, ...state.roots])];
    save();
    route();
  } catch (err) {
    alert(err.message);
  }
  e.target.value = "";
};

route();
