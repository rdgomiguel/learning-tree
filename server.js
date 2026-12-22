#!/usr/bin/env node
// Learning Tree — servidor local que conversa com o Claude usando o login do Claude Code.
// Zero dependências: só módulos nativos do Node (>= 18).

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const HOST = "127.0.0.1"; // só a sua máquina: ninguém na rede gasta a sua assinatura
const PORT = Number(process.env.PORT) || 4317;
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const PUBLIC_DIR = path.join(__dirname, "public");
const MODELS = new Set(["sonnet", "opus", "haiku"]);

// Fontes do Claude: são proprietárias, então não vêm no repositório. Se o app Claude
// estiver instalado nesta máquina, usamos as fontes dele; senão, a fonte do sistema.
const FONT_DIRS = [
  process.env.CLAUDE_FONTS_DIR,
  "/Applications/Claude.app/Contents/Resources/fonts",
  path.join(os.homedir(), "Applications/Claude.app/Contents/Resources/fonts"),
].filter(Boolean);
const FONT_FILES = {
  "anthropic-sans.ttf": "AnthropicSans-Romans-Variable-25x258.ttf",
  "anthropic-sans-italic.ttf": "AnthropicSans-Italics-Variable-25x258.ttf",
};

function serveFont(name, res) {
  const file = FONT_FILES[name];
  const dir = file && FONT_DIRS.find((d) => fs.existsSync(path.join(d, file)));
  if (!dir) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": "font/ttf", "Cache-Control": "max-age=86400" });
  fs.createReadStream(path.join(dir, file)).pipe(res);
}

// Pasta vazia como cwd: nenhum CLAUDE.md ou arquivo de projeto vaza para as respostas.
const SANDBOX_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "learning-tree-"));

const SYSTEM_PROMPT = `Você é um tutor paciente e didático. O usuário está estudando um assunto navegando em árvore: ele lê uma explicação, e quando encontra um conceito que não domina, abre uma nova página só sobre aquele conceito.

Regras de escrita:
- Responda em português do Brasil, em Markdown (títulos ##, listas, **negrito**, \`código\`, blocos de código quando útil).
- Seja claro e direto. Comece pela ideia central em 1–2 frases, depois desenvolva com exemplos concretos e analogias.
- Marque com [[colchetes duplos]] os conceitos técnicos ou pré-requisitos que o leitor talvez não conheça e que mereçam uma página própria. Ex.: "o [[hash criptográfico]] garante...". Marque entre 3 e 10 conceitos, cada um só na primeira vez em que aparece. Não marque palavras comuns nem o próprio tema da página.
- Não termine oferecendo ajuda ou fazendo perguntas ao usuário.`;

const WEB_RULES = `
Acesso à web:
- Você pode usar WebSearch e WebFetch. Use quando o assunto depende de fatos atuais, números, versões, datas, notícias ou detalhes que você não tem certeza; para conceitos estáveis, responda direto, sem pesquisar.
- Não narre a pesquisa ("vou pesquisar..."): entregue só a explicação final.
- Se usou a web, termine com uma seção "## Fontes" listando os links usados no formato [título](url).`;

const NO_WEB_RULES = `
- Não use links externos.`;

function buildPrompt({ question, path: trail = [], excerpt = "", passage = "", passageIsCode = false, asked = false }) {
  if (!trail.length) {
    return `Explique o seguinte assunto:\n\n${question}`;
  }
  const route = trail.map((t, i) => `${"  ".repeat(i)}- ${t}`).join("\n");
  if (passage && asked) {
    return [
      `Estou estudando em profundidade. Caminho até aqui (do tema raiz à página atual):\n${route.split("\n").slice(0, -1).join("\n") || route}`,
      passageIsCode
        ? `Estou olhando este código da página atual:\n\`\`\`\n${passage}\n\`\`\``
        : `Estou olhando este trecho da página atual:\n"""\n${passage}\n"""`,
      excerpt ? `Ele faz parte deste parágrafo:\n"""\n${excerpt}\n"""` : "",
      `Minha pergunta sobre ele: **${question}**`,
      `Responda a pergunta diretamente, no contexto do trecho e do caminho acima. Comece pela resposta em 1–2 frases e depois explique o necessário, com exemplo se ajudar. O trecho já aparece na tela, então não o repita inteiro.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  if (passage) {
    return [
      `Estou estudando em profundidade. Caminho até aqui (do tema raiz à página atual):\n${route}`,
      passageIsCode
        ? `Não entendi este código da página atual:\n\`\`\`\n${passage}\n\`\`\``
        : `Não entendi este trecho da página atual:\n"""\n${passage}\n"""`,
      excerpt ? `Ele faz parte deste parágrafo:\n"""\n${excerpt}\n"""` : "",
      passageIsCode
        ? `Explique o código parte por parte, em termos simples, citando cada linha em \`código\` quando falar dela. Assuma que eu não conheço a linguagem nem os termos técnicos. O código já aparece na tela, então não o repita inteiro.`
        : `Reexplique o trecho em termos mais simples, frase por frase se ajudar, com um exemplo concreto. Assuma que eu não conheço os termos técnicos dele. Não use o título "Trecho" nem repita o trecho inteiro.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  return [
    `Estou estudando em profundidade. Caminho até aqui (do tema raiz ao conceito atual):\n${route}`,
    excerpt ? `Eu estava lendo este trecho e travei:\n"""\n${excerpt}\n"""` : "",
    `Explique o conceito: **${question}**`,
    `Explique-o no contexto do caminho acima (por que ele importa ali), assumindo que eu não conheço o conceito. Seja mais curto que uma página inteira: foque no que preciso para voltar e entender o trecho.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function handleAsk(req, res) {
  let body = "";
  req.on("data", (c) => {
    body += c;
    if (body.length > 200_000) req.destroy();
  });
  req.on("end", () => {
    let input;
    try {
      input = JSON.parse(body);
    } catch {
      res.writeHead(400).end("JSON inválido");
      return;
    }
    if (!input.question || typeof input.question !== "string") {
      res.writeHead(400).end("Campo 'question' obrigatório");
      return;
    }
    const model = MODELS.has(input.model) ? input.model : "sonnet";
    const web = input.web !== false;
    const webTools = "WebSearch,WebFetch";

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const args = [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools", web ? webTools : "",
      ...(web ? ["--allowedTools", webTools] : []),
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
      "--model", model,
      "--system-prompt", SYSTEM_PROMPT + (web ? WEB_RULES : NO_WEB_RULES),
    ];
    // Sem shell: o texto do usuário vai pelo stdin e não pode virar comando.
    const child = spawn(CLAUDE_BIN, args, { cwd: SANDBOX_DIR, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end(buildPrompt(input));

    let buffer = "";
    let stderr = "";
    let finished = false;
    let usedTool = false;
    const finish = (event, data) => {
      if (finished) return;
      finished = true;
      sse(res, event, data);
      res.end();
    };

    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const ev = msg.type === "stream_event" ? msg.event : null;
        if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") {
          sse(res, "delta", { text: ev.delta.text });
        } else if (ev?.type === "content_block_start" && ev.content_block?.type === "tool_use") {
          // Texto escrito antes de uma pesquisa é rascunho: o cliente descarta e mostra o status.
          usedTool = true;
          const label = ev.content_block.name === "WebFetch" ? "Lendo uma página na web…" : "Pesquisando na web…";
          sse(res, "status", { text: label, reset: true });
        } else if (ev?.type === "content_block_start" && ev.content_block?.type === "text" && usedTool) {
          sse(res, "status", { text: "", reset: true });
        } else if (msg.type === "result") {
          if (msg.is_error) finish("error", { message: msg.result || "Erro desconhecido do Claude" });
          else finish("done", { text: msg.result });
        }
      }
    });
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", (err) => {
      finish("error", {
        message:
          err.code === "ENOENT"
            ? `Não encontrei o comando "${CLAUDE_BIN}". Instale o Claude Code e faça login (rode "claude" uma vez no terminal).`
            : err.message,
      });
    });
    child.on("close", (code) => {
      finish("error", { message: stderr.trim() || `O claude encerrou com código ${code}` });
    });
    res.on("close", () => {
      if (!finished) child.kill();
    });
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end("Não encontrado");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  // Bloqueia sites de terceiros tentando usar o servidor pelo seu navegador.
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    res.writeHead(403).end();
    return;
  }
  if (req.method === "POST" && req.url === "/api/ask") return handleAsk(req, res);
  if (req.method === "GET" && req.url.startsWith("/fonts/")) return serveFont(req.url.slice(7), res);
  if (req.method === "GET") return serveStatic(req, res);
  res.writeHead(405).end();
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Learning Tree rodando em http://${HOST === "127.0.0.1" ? "localhost" : HOST}:${PORT}\n`);
});

process.on("exit", () => fs.rmSync(SANDBOX_DIR, { recursive: true, force: true }));
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
