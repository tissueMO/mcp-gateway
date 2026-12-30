<div align="center">
  <img src="assets/icon.png" alt="MCP Gateway" width="160" height="160" />
  <h1>MCP Gateway</h1>
</div>

ChatGPT や Gemini などの AI エージェントから、家庭用アプリを操作するための MCP ゲートウェイです。
利用者と AI エージェントの組ごとに、任せる操作を選べます。

## 仕組み

```mermaid
flowchart LR
    ChatGPT --> Cognito
    Gemini --> Cognito
    ChatGPT --> API["API Gateway"]
    Gemini --> API
    API -->|"認証済みの POST /mcp"| Lambda
    Lambda -->|"権限と接続先を取得"| SSM
    Lambda --> Shopping["買い物リスト"]
    Lambda --> Other["許可した API"]
```

API Gateway が Cognito の JWT を検証します。
Lambda がアクセストークンから取得するのは、利用者の `sub` とアプリクライアントの `client_id` です。

ツールの一覧取得時と実行時に、AWS Systems Manager（SSM）パラメーターストアの権限設定を確認します。
一覧に表示され、実行できるのは、利用者とアプリクライアントの組に許可された操作だけです。

認証なしで利用できるのは、稼働状況を返す `GET /`、認証先を案内する Discovery、アイコン、CORS のプリフライトです。
ツールの監査ログにはリクエスト ID、利用者 ID、許可を確認できたツール名、結果、処理時間だけを記録します。

## ツール一覧

| 操作 | ツール名・権限名 | 実装 |
| --- | --- | --- |
| 任意API呼び出し | `call_api` | [call-api.ts](src/tools/call-api.ts) |
| 未購入商品の一覧取得 | `shopping_list_items` | [shopping.ts](src/tools/shopping.ts) |
| 商品の追加 | `shopping_add_item` | [shopping.ts](src/tools/shopping.ts) |
| 購入確定 | `shopping_complete_items` | [shopping.ts](src/tools/shopping.ts) |

[ツールの登録一覧](src/tools/index.ts) と [共通インターフェース](src/tools/tool.ts) は Lambda とローカルサーバーで共用します。

### 任意API呼び出し（`call_api`）

登録した接続先のうち、HTTP メソッドと相対パスの組が許可されている API を呼び出します。
パスはクエリーを除いて完全一致で照合します。
リダイレクトには従いません。

| 引数 | 指定内容 |
| --- | --- |
| `target`（必須） | 接続先の名前（大文字と小文字は区別しません） |
| `method`（必須） | `GET`、`POST`、`PUT`、`PATCH`、`DELETE` のいずれか |
| `path` | ベース URL からの相対パス（省略時は `/`） |
| `query` | 追加のクエリーパラメーター（キーと値は文字列） |
| `headers` | 接続先の固定ヘッダーに含まれない `Accept` と `Content-Type` |
| `body` | リクエスト本文の文字列 |
| `formData` | フォームのキーと値（URL エンコードして送信） |

### 買い物リスト

ゲートウェイが Nuxt のベース URL に表のパスを付けて呼び出します。
入力には表の項目だけを指定します。

| ツール | 入力例 | API | 応答例 |
| --- | --- | --- | --- |
| `shopping_list_items` | `{}` | GET `/api/integrations/v1/items` | `{"items":[{"id":"a","text":"牛乳","checked":true}]}` |
| `shopping_add_item` | `{"text":"牛乳"}` | POST `/api/integrations/v1/items` | `{"item":{"id":"a","text":"牛乳"}}` |
| `shopping_complete_items` | `{"ids":["a"]}` | POST `/api/integrations/v1/items/complete` | `{"updatedCount":1}` |

`checked` は商品の仮チェック状態です。
`true` でも購入は未確定なので、商品は未購入一覧に残ります。

購入確定には重複のない商品 ID を1件以上指定します。
`updatedCount` は今回更新した件数です。

書き込みは自動再送しません。
追加結果が不明な場合は、再度追加する前に一覧を確認してください。

## 配備の準備

Docker Compose と、配備に使う AWS 認証情報を用意します。
開発コンテナーには `~/.aws` が読み取り専用でマウントされます。
[.env.example](.env.example) を `.env` にコピーし、配備用のリソースに合わせて次の項目をすべて設定してください。

| 環境変数 | 設定する値 |
| --- | --- |
| `AWS_REGION` | 配備先のリージョン |
| `DOMAIN_NAME` | ゲートウェイの公開ドメイン名 |
| `HOSTED_ZONE_ID` | Route 53 のパブリックホストゾーン ID |
| `CERTIFICATE_ARN` | 配備先リージョンで公開ドメインに発行した ACM 証明書の ARN |
| `COGNITO_USER_POOL_ID` | 利用者を登録した Cognito ユーザープールの ID |
| `COGNITO_DOMAIN` | ユーザープールのログイン用ドメイン名（`https://` は付けません） |
| `CHATGPT_CALLBACK_URL` | ChatGPT の OAuth リダイレクト URI |
| `GEMINI_CALLBACK_URL` | Gemini の OAuth リダイレクト URI |
| `TARGETS_PARAMETER_NAME` | 任意API呼び出しの接続先を保存する SSM パラメーター名 |
| `PERMISSIONS_PARAMETER_NAME` | 操作権限を保存する SSM パラメーター名 |
| `SHOPPING_PARAMETER_NAME` | 買い物リストの接続設定を保存する SSM パラメーター名 |
| `SAM_S3_BUCKET` | 配備用に作成した S3 バケットの名前 |

### SSM に登録する値

用途ごとに異なるパラメーターを作成し、`/` で始まる名前をそれぞれの環境変数に指定します。
以下の JSON は設定例です。

秘密情報を含む値には SecureString を使ってください。
独自の KMS キーを使う場合は Lambda 実行ロールに復号権限も必要です。

#### 任意API呼び出しの接続先（`TARGETS_PARAMETER_NAME`）

`call_api` を許可すると、ここに登録した全ルートを使えます。
AI エージェントはクエリーと本文を指定でき、呼び出しに成功すると応答本文を受け取ります。

削除や支払い、任意の処理を代行する API、秘密情報を返す API、買い物専用の接続先や認証情報は登録しないでください。

```json
{
  "home": {
    "baseUrl": "https://home.example.com/app",
    "routes": [{ "method": "GET", "path": "/status" }]
  }
}
```

この例では `{"target":"home","method":"GET","path":"/status"}` で稼働状況を取得できます。

#### 操作権限（`PERMISSIONS_PARAMETER_NAME`）

初回配備では、アプリクライアント ID が発行されるまで `[]` を登録しておきます。
配備後に Cognito の利用者 ID と、SAM が出力したアプリクライアント ID で以下のプレースホルダーを置き換えます。
利用者とアプリクライアントの組ごとに1件ずつ登録してください。

```json
[
  {
    "sub": "<利用者のsub>",
    "clientId": "<ChatGptClientId>",
    "tools": ["shopping_list_items"]
  },
  {
    "sub": "<利用者のsub>",
    "clientId": "<GeminiClientId>",
    "tools": ["shopping_list_items", "shopping_add_item", "shopping_complete_items", "call_api"]
  }
]
```

#### 買い物リストの接続設定（`SHOPPING_PARAMETER_NAME`）

次の JSON を SecureString で登録します。
専用トークンは Nuxt の非公開ランタイム設定と同じ値にします。

```json
{ "baseUrl": "https://shop.example.com/list/", "token": "<専用トークン>" }
```

Lambda は専用トークンを Bearer 認証に使います。
CloudFront がログイン画面へ転送する構成では、既存の認証を維持し、サーバー間通信用の認証付き経路を用意してください。

## ビルドと配備

### ローカルでの検証

リポジトリーのルートで次のコマンドを実行します。
テストでは SSM と HTTP 通信をモックに置き換えます。

```bash
docker compose build
docker compose run --rm app npm ci
docker compose run --rm app npm run lint
docker compose run --rm app npm run typecheck
docker compose run --rm app npm test
docker compose run --rm app npm run build
docker compose run --rm app npm run build:local
docker compose run --rm app sam validate --lint -t template.yaml
docker compose run --rm app sam build
```

TypeScript の書式は `docker compose run --rm app npm run format` で整えます。

### AWS への配備

次のコマンドは AWS のリソースを作成または更新します。
配備先と設定値を確認してから実行してください。

```bash
docker compose run --rm app npm run deploy
```

配備後は `PERMISSIONS_PARAMETER_NAME` で指定した SSM パラメーターに、利用者 ID とアプリクライアント ID の組ごとに許可する操作を登録してください。

## AI エージェントの接続

各エージェントには SAM の出力 `CustomDomainUrl` を MCP サーバー URL として指定します。
認証方式は OAuth 2.0 の認可コードフローです。
`DiscoveryUrl` で認可先を確認できます。
トークンの取得先は `OAuthTokenEndpoint` です。
スコープは `https://<DOMAIN_NAME>/mcp.access` です。

### ChatGPT

ChatGPT のリダイレクト URI が `CHATGPT_CALLBACK_URL` の値と一致することを確認してください。
ChatGPT に設定するのは、SAM が出力した `ChatGptClientId` と、対応する Cognito アプリクライアントのシークレットです。

上の権限例で ChatGPT に許可した操作は未購入商品の一覧取得だけです。

### Gemini

Gemini のリダイレクト URI が `GEMINI_CALLBACK_URL` の値と一致することを確認してください。
Gemini に設定するのは、SAM が出力した `GeminiClientId` と、対応する Cognito アプリクライアントのシークレットです。

上の権限例で Gemini に許可した操作は買い物リストの3操作と任意API呼び出しです。

## 動作確認

各エージェントでログインし、`initialize` の後に `tools/list` を実行します。
委任した操作だけが表示されることと、権限のない操作が拒否されることを確認します。

配備先の初期化と一覧取得は、検証用のアクセストークンを環境変数 `MCP_ACCESS_TOKEN` に設定した状態でも確認できます。

```bash
docker compose run --rm -e MCP_ACCESS_TOKEN app node scripts/verify-integration.mjs
```

ローカルの MCP Inspector は Cognito のログインを省き、実際の SSM と接続先にアクセスします。
検証用のパラメーター名を使い、`.env` の `LOCAL_SUB` と `LOCAL_CLIENT_ID` に検証用の利用者とクライアントの ID を設定してください。

```bash
docker compose run --rm -p 5173:5173 app npm run inspect
```

## ライセンス

MIT
