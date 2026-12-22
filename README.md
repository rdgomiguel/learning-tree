# 🌳 Learning Tree

Estude qualquer assunto **em árvore**. Você pergunta, o Claude explica. Quando aparecer um conceito que você não domina, clique nele (ou selecione o trecho) e abra uma página só sobre ele. Aprofunde quantas vezes quiser e volte para onde estava lendo.

- **Conceitos clicáveis:** o Claude destaca os termos que talvez você não conheça.
- **Selecione qualquer trecho** e escolha **Aprofundar** (abre uma página explicando aquilo) ou **Perguntar** (você escreve uma pergunta sobre o trecho). Código selecionado aparece formatado e fica fixo no topo enquanto você lê.
- **Pergunte livremente** no fim de cada página.
- **Contexto preservado:** cada página sabe o caminho até ela e o trecho onde você travou, e explica o conceito *naquele* contexto.
- **Volta exatamente onde parou:** cada página lembra a posição de leitura. Os botões voltar/avançar do navegador funcionam.
- **Árvore lateral**, vários estudos salvos, exportar/importar em JSON.
- Escolha de modelo: Sonnet, Opus ou Haiku.
- **Acesso à web:** quando o assunto depende de fatos atuais, o Claude pesquisa e lê páginas, e lista as fontes no fim. Dá para desligar na barra lateral.

## Como funciona (sem API key)

O Learning Tree não usa a API da Anthropic. Ele roda na sua máquina e chama o [Claude Code](https://claude.com/claude-code) que você já tem instalado e logado, então o uso sai da **sua própria assinatura do Claude**.

```
navegador  ──►  server.js (localhost)  ──►  claude -p  ──►  sua conta do Claude
```

- O servidor só aceita conexões da sua própria máquina (`127.0.0.1`).
- O Claude roda numa pasta vazia, sem MCPs e só com as ferramentas de pesquisa e leitura na web (`WebSearch` e `WebFetch`). Ele não executa comandos nem mexe em arquivos. Com a web desligada, fica sem nenhuma ferramenta.
- Se o app [Claude](https://claude.ai/download) para Mac estiver instalado, o Learning Tree usa a mesma fonte dele (Anthropic Sans), lida direto do app na sua máquina. As fontes são da Anthropic e não vêm neste repositório. Sem o app, usa a fonte do sistema.
- Seus estudos ficam salvos no navegador (`localStorage`). Nada vai para nenhum servidor além do próprio Claude.

## Requisitos

- [Node.js](https://nodejs.org) 18 ou mais novo
- [Claude Code](https://claude.com/claude-code) instalado e logado (rode `claude` uma vez no terminal e faça login)

Não há dependências para instalar.

## Como usar

```bash
git clone https://github.com/rdgomiguel/learning-tree.git
cd learning-tree
node server.js
```

Abra <http://localhost:4317>.

### Opções

| Variável     | Padrão   | Para quê                                    |
| ------------ | -------- | ------------------------------------------- |
| `PORT`       | `4317`   | Porta do servidor local                     |
| `CLAUDE_BIN` | `claude` | Caminho do executável do Claude Code        |
| `CLAUDE_FONTS_DIR` | — | Pasta com as fontes do app Claude, se não estiver em `/Applications` |

Exemplo: `PORT=8080 node server.js`

## Estrutura

```
server.js          servidor local (Node puro) que chama o claude e transmite a resposta
public/index.html  página
public/app.js      árvore, navegação, seleção, persistência
public/markdown.js renderizador de Markdown seguro (escapa todo HTML)
public/style.css   visual (tema claro e escuro automáticos)
```

Para mudar o jeito como o Claude explica, edite `SYSTEM_PROMPT` e `buildPrompt` em `server.js`.

## Limitação

Não dá para hospedar como site público (GitHub Pages, por exemplo), porque cada pessoa precisa usar o próprio login do Claude Code na própria máquina.

## Licença

MIT
