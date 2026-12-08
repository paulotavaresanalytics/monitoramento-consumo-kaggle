# Contribuindo

Obrigado por ajudar. O projeto é pequeno e direto.

## Ambiente

O jeito mais rápido é o **GitHub Codespaces** (Code → Codespaces → Create): o `devcontainer` já instala tudo. Localmente: Node.js 20+ e `npm ci`.

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

A CI roda exatamente isso, mais `npm run format:check`. Use `npm run format` antes de commitar.

## Testar a extensão de verdade

O Chrome não roda no Codespace. Rode `npm run package`, baixe o `.zip`, descompacte e carregue em `chrome://extensions` (Modo do desenvolvedor → Carregar sem compactação). Para ver os erros: na página da extensão, abra o console do **service worker**.

## Regras do projeto

- **Funções puras separadas do Chrome.** Parsing e cálculos ficam em `src/kaggle/parse.ts` e `weekly-cpu.ts` com testes; o que usa `chrome.*` ou rede fica em `client`, `firebase` e `background`.
- **Sem `innerHTML`.** Textos vindos do Kaggle entram só por `textContent` (`src/popup/dom.ts`).
- **Tokens nunca em disco.** Nada de `chrome.storage.local`/`sync` para credenciais, e nada de token em log, teste ou issue.
- **Permissões mínimas.** Qualquer permissão nova precisa de justificativa no PR.
- **Rota do Kaggle mudou?** Atualize `docs/API-KAGGLE.md` junto com o código.

## Commits e PRs

Mensagens curtas no imperativo (`corrige leitura da cota sem GPU`). Um assunto por PR, com o checklist do template preenchido.
