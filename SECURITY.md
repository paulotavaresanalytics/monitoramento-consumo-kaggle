# Segurança

## Reportar uma vulnerabilidade

Use **Security → Report a vulnerability** neste repositório (aviso privado do GitHub). Não abra issue pública para falhas que expõem credenciais ou dados de contas. Respondo assim que possível.

## O que a extensão toca

- Cookie `XSRF-TOKEN` do `kaggle.com` (leitura) e o login já existente do navegador no Kaggle.
- Um token temporário do Firebase para ler o uso das suas sessões, guardado só em `chrome.storage.session` (memória) e descartado em até 50 min ou quando a sessão termina.
- Nenhum dado é enviado a servidores do projeto: não existe servidor, analytics nem telemetria.

## Boas práticas ao relatar

Nunca cole tokens, cookies, `authToken`, `idToken` ou `refreshToken` em issues, PRs ou capturas de tela.
