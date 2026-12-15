# Armazenamento e cópia no Google Drive

## Como funciona

1. A extensão guarda tudo em `chrome.storage.local` (limite de 10 MB do Chrome).
2. Depois de cada leitura ela confere o espaço usado. Abaixo do limite (80%, ajustável em **Armazenamento**) não faz nada.
3. Acima do limite:
   - **Drive já autorizado:** envia o consumo mais antigo para a pasta **App de Consumo - Kaggle** e só então o remove do Chrome. Se o envio falhar, nada é apagado.
   - **Drive ainda não autorizado:** marca o aviso no painel e mostra uma notificação. O Google só abre a tela de permissão quando você clica em **Conectar ao Google Drive**.
   - **Drive recusado e Chrome perto de lotar (95%):** apara o mais antigo localmente para o Chrome não recusar gravações. Sem o Drive, esse dado se perde.
4. Se um nível não bastar, a extensão repete com um corte mais fundo (nível 2).

## O que vai para o Drive

Um arquivo `consumo-<de>_a_<até>-<data>.json` por arquivamento, com `version`, `exportedAt`, o consumo diário por notebook (`ledger`), as execuções antigas (`runs`), as leituras (`samples`) e o histórico curto (`history`). O que fica no Chrome:

| Nível | Totais por dia | Leituras de CPU/RAM |
| ----- | -------------- | ------------------- |
| 1     | últimos 7 dias | últimas 6 h         |
| 2     | últimos 2 dias | última 1 h          |

Os JSON ficam no Drive para você consultar; a extensão não os lê de volta.

## Privacidade

- Escopo `https://www.googleapis.com/auth/drive.file`: a extensão enxerga só os arquivos e a pasta que ela mesma criou, nunca o resto do seu Drive.
- Se você apagar a pasta, a extensão cria outra na próxima vez. Para revogar o acesso: <https://myaccount.google.com/permissions>.
- Desligue **Permitir cópia no Google Drive** para nunca usar o Drive.

## Configuração (quem compila a extensão)

O login Google usa `chrome.identity.getAuthToken`, que precisa de um cliente OAuth seu:

1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto e ative a **Google Drive API**.
2. Configure a tela de consentimento (escopo `drive.file`) e, se o app estiver em teste, adicione seu e-mail como usuário de teste.
3. Crie um **ID do cliente OAuth** do tipo **Extensão do Chrome**. Ele pede o ID da extensão, que no modo "Carregar sem compactação" muda conforme a pasta. Para fixá-lo, gere uma chave (`openssl genrsa 2048 | openssl rsa -pubout -outform DER | base64 -w0`) e passe a parte pública em `EXTENSION_PUBLIC_KEY`.
4. Compile com as variáveis:

   ```bash
   GOOGLE_OAUTH_CLIENT_ID="...apps.googleusercontent.com" EXTENSION_PUBLIC_KEY="..." npm run build
   ```

Sem `GOOGLE_OAUTH_CLIENT_ID` o botão do Drive falha com erro de permissão, e o resto da extensão funciona normalmente. O ID do cliente OAuth é público (vai no manifest) e não é segredo.
