<div align="center">
  <img src="assets/icon.png" alt="MCP Gateway" width="160" height="160" />
  <h1>MCP Gateway</h1>
</div>

ChatGPT や Gemini などの AI エージェントから、家庭用アプリを操作するための MCP ゲートウェイです。
AI エージェントに許可する操作は Cognito のカスタムスコープで管理します。

## 仕組み

```mermaid
flowchart LR
    ChatGPT --> Cognito
    Gemini --> Cognito
    ChatGPT --> API["API Gateway"]
    Gemini --> API
    API -->|"認証済みの POST /mcp"| Lambda
    Lambda -->|"接続先と専用トークンを取得"| SSM
    Lambda --> Proxy["外部の Proxy API"]
    Proxy --> Shopping["買い物リスト"]
    Proxy --> Scheduler["我が家のスケジューラー"]
    Lambda --> Other["許可した API"]
```

API Gateway が Cognito のアクセストークンと共通スコープ `mcp.access` を検証します。
利用者が異なっても、スコープが同じなら使えるツールは同じです。
ツールの一覧取得時と実行時には、アクセストークンに含まれる操作別のスコープを確認します。
共通スコープだけではツールを使えません。

買い物とスケジューラーは同じ読み取り・書き込みスコープを使います。
`mcp.read` で両アプリの読み取り、`mcp.write` で両アプリへの書き込みを許可します。
`mcp.write` に読み取り権限は含まれません。
許可済みの範囲に新しいツールを追加した場合は、クライアントのツール一覧を更新してください。

認証なしで利用できるのは、稼働状況を返す `GET /`、認証先を案内する Discovery、アイコン、CORS のプリフライトです。
ツールの監査ログにはリクエスト ID、利用者 ID、許可を確認できたツール名、結果、処理時間だけを記録します。

## ツール一覧

| 操作 | ツール名 | 操作スコープ | 実装 |
| --- | --- | --- | --- |
| 任意API呼び出し | `call_api` | `api.call` | [call-api.ts](src/tools/call-api.ts) |
| 未購入商品の一覧取得 | `shopping_list_items` | `mcp.read` | [shopping.ts](src/tools/shopping.ts) |
| 商品の追加 | `shopping_add_item` | `mcp.write` | [shopping.ts](src/tools/shopping.ts) |
| 購入確定 | `shopping_complete_items` | `mcp.write` | [shopping.ts](src/tools/shopping.ts) |
| 設定の一覧取得 | `scheduler_list_schedules` | `mcp.read` | [scheduler.ts](src/tools/scheduler.ts) |
| 期間内の実行予定取得 | `scheduler_get_timeline` | `mcp.read` | 同上 |
| 臨時実行の予約 | `scheduler_create_spot` | `mcp.write` | 同上 |
| 定期実行の抑制 | `scheduler_create_silence` | `mcp.write` | 同上 |

[ツールの登録一覧](src/tools/index.ts) と [共通インターフェース](src/tools/tool.ts) は Lambda とローカルサーバーで共用します。

### 任意API呼び出し（`call_api`）

登録した接続先ごとに、許可する HTTP メソッドと相対パスの組を `routes` で指定します。
`"routes": "*"` を指定した接続先では、外部スキルが下表のメソッドと相対パスを選べます。
個別に指定したパスの照合条件は、クエリーを除く完全一致です。
リダイレクトには従いません。

| 引数 | 指定内容 |
| --- | --- |
| `target`（必須） | 接続先の名前（大文字と小文字は区別しません） |
| `method`（必須） | `GET`、`POST`、`PUT`、`PATCH`、`DELETE` のいずれか |
| `path` | ベース URL からの相対パス（省略時は `/`） |
| `query` | 追加のクエリーパラメーター（キーと値は文字列） |
| `headers` | 固定値と重複しない `Accept`、`Content-Type`、明示的に許可された `Authorization` |
| `body` | リクエスト本文の文字列 |
| `formData` | フォームのキーと値（URL エンコードして送信） |

### 買い物リスト

ゲートウェイが Nuxt のベース URL に表のパスを付けて呼び出します。
入力には表の項目だけを指定します。

| ツール | 入力例 | API | 応答例 |
| --- | --- | --- | --- |
| `shopping_list_items` | `{}` | GET `/api/integrations/items` | `{"items":[{"id":"a","text":"牛乳","checked":true}]}` |
| `shopping_add_item` | `{"text":"牛乳"}` | POST `/api/integrations/items` | `{"item":{"id":"a","text":"牛乳"}}` |
| `shopping_complete_items` | `{"ids":["a"]}` | POST `/api/integrations/items/complete` | `{"updatedCount":1}` |

`checked` は商品の仮チェック状態です。
`true` でも購入は未確定なので、商品は未購入一覧に残ります。

購入確定には重複のない商品 ID を1件以上指定します。
`updatedCount` は今回更新した件数です。

書き込みは自動再送しません。
追加結果が不明な場合は、再度追加する前に一覧を確認してください。

### 我が家のスケジューラー

設定一覧と将来の実行予定を確認できます。
臨時実行の予約と定期実行の抑制は別の権限で許可します。
Webhook の URL や設定全体の置き換えは公開しません。
日時は JST、`YYYY-MM-DDTHH:mm` 形式です。
実行予定は現在以降、31日以内の期間で取得できます。
抑制は定期実行だけに適用され、臨時予約は実行されます。
連携APIのエラー形式は買い物リストと共通です。更新競合は409（`CONFLICT`）として扱います。
予約・抑制の登録結果が不明な場合は、再登録する前に一覧を確認してください。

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
| `SHOPPING_BASE_URL` | 買い物用プロキシーの HTTPS ベース URL（CloudFormation の `ShoppingBaseUrl`） |
| `SHOPPING_PARAMETER_NAME` | 買い物リストの専用トークンを保存する SSM パラメーター名 |
| `SCHEDULER_BASE_URL` | スケジューラー用プロキシーの HTTPS ベース URL |
| `SCHEDULER_PARAMETER_NAME` | スケジューラーの専用トークンを保存する SSM パラメーター名 |
| `SAM_S3_BUCKET` | 配備用に作成した S3 バケットの名前 |

### SSM に登録する値

AWS Systems Manager（SSM）パラメーターストアに次の3件を用意し、`/` で始まる名前をそれぞれの環境変数に指定します。

秘密情報を含む値には SecureString を使ってください。
独自の KMS キーを使う場合は Lambda 実行ロールに復号権限も必要です。

#### 任意API呼び出しの接続先（`TARGETS_PARAMETER_NAME`）

`call_api` を許可すると、ここに登録した全ルートを使えます。
AI エージェントはクエリーと本文を指定でき、呼び出しに成功すると応答本文を受け取ります。

削除や支払い、任意の処理を代行する API、秘密情報を返す API、買い物やスケジューラー専用の接続先と認証情報は登録しないでください。

```json
{
  "home": {
    "baseUrl": "https://home.example.com/app",
    "routes": [{ "method": "GET", "path": "/status" }]
  }
}
```

この例では `{"target":"home","method":"GET","path":"/status"}` で稼働状況を取得できます。

外部スキルから Bearer トークンを受け取る接続先に限り、接続設定に `"allowedHeaders": ["authorization"]` を追加します。
認証情報は指定したホストだけに送信し、リダイレクト先には転送しません。
`"routes": "*"` は DELETE も許可するため、接続先に渡す認証情報の権限を確認してください。

#### 買い物リストの専用トークン（`SHOPPING_PARAMETER_NAME`）

Nuxt の `NUXT_INTEGRATION_API_TOKEN` と同じトークン文字列を SecureString で登録します。
JSON の引用符や `Bearer ` は付けません。
Lambda がリクエストの送信時に `Authorization` ヘッダーを組み立てます。

### 買い物用プロキシー

`SHOPPING_BASE_URL` にはシステム間通信用の API Gateway の URL を、アプリの公開パスまで含めて指定します（例 `https://proxy.example.com/shopping-list/`）。
ゲートウェイはこの URL に連携 API のパスを追加します。
画面用の CloudFront は経由しません。

買い物用プロキシーはほかのプロキシーと同様に手動で管理します。
MCP Gateway の配備ではプロキシーを作成・更新しません。
一覧取得、追加、購入確定の3ルートを事前に用意してください。
プロキシーは HTTP メソッド、パス、認証ヘッダー、本文を買い物アプリに転送します。
専用トークンは買い物アプリが検証します。

### スケジューラー用プロキシー

買い物用と同様に、手動管理の HTTPS プロキシーを用意します。
スケジューラーの連携 API の一覧・実行予定取得（GET）と予約・抑制（POST）の4ルートだけを転送してください。
SSM にはスケジューラー側の `NUXT_INTEGRATION_API_TOKEN` と同じ値を SecureString として登録します。
トークンは買い物用と分け、認証ヘッダーをスケジューラーに転送します。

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
docker compose run --rm app sam build -t template.yaml
```

TypeScript の書式は `docker compose run --rm app npm run format` で整えます。

### AWS への配備

GitHub Actions（[.github/workflows/cicd.yml](.github/workflows/cicd.yml)）がプルリクエスト時に検証を、`main` へのプッシュ時および手動実行時に検証と SAM 配備を実行します。
GitHub リポジトリーのシークレットに AWS 配備用 OIDC ロールの `AWS_ROLE_ARN` を、変数（`vars`）に「配備の準備」の表にある各環境変数を登録してください。

ローカルから手動で配備する場合は、プロキシー経由の一覧取得でトークンなしなら 401、正しいトークンなら 200 が返ることを確認したうえで次のコマンドを実行します。

```bash
docker compose run --rm app npm run deploy
```

SAM は両アプリクライアントで表の操作を要求できるように設定します。
要求できる操作をクライアント別に絞るには、該当する `AllowedOAuthScopes` から不要な操作を外してください。

## AI エージェントの接続

各エージェントには SAM の出力 `CustomDomainUrl` を MCP サーバー URL として指定します。
認証方式は OAuth 2.0 の認可コードフローです。
`DiscoveryUrl` で認可先を確認できます。
トークンの取得先は `OAuthTokenEndpoint` です。
Cognito のリソースサーバー識別子と OAuth の `resource` には、末尾の `/mcp` を含む MCP サーバー URL を使います。
共通スコープと必要な操作スコープを、空白で区切って要求します。
各カスタムスコープの先頭に `https://<DOMAIN_NAME>/mcp/` を付けます。
権限を変更したら、各エージェントで再認可してください。

### ChatGPT

ChatGPT のリダイレクト URI が `CHATGPT_CALLBACK_URL` の値と一致することを確認してください。
ChatGPT に設定するのは、SAM が出力した `ChatGptClientId` と、対応する Cognito アプリクライアントのシークレットです。

一覧取得だけを要求する例です。

```text
https://<DOMAIN_NAME>/mcp/mcp.access https://<DOMAIN_NAME>/mcp/mcp.read
```

### Gemini

Gemini のリダイレクト URI が `GEMINI_CALLBACK_URL` の値と一致することを確認してください。
Gemini に設定するのは、SAM が出力した `GeminiClientId` と、対応する Cognito アプリクライアントのシークレットです。

買い物とスケジューラーを含む全ツールを要求する例です。

```text
https://<DOMAIN_NAME>/mcp/mcp.access https://<DOMAIN_NAME>/mcp/api.call https://<DOMAIN_NAME>/mcp/mcp.read https://<DOMAIN_NAME>/mcp/mcp.write
```

## 動作確認

各エージェントでログインし、`initialize` の後に `tools/list` を実行します。
委任した操作だけが表示されることと、権限のない操作が拒否されることを確認します。

配備先の初期化と一覧取得は、検証用のアクセストークンを環境変数 `MCP_ACCESS_TOKEN` に設定した状態でも確認できます。

```bash
docker compose run --rm -e MCP_ACCESS_TOKEN app node scripts/verify-integration.mjs
```

ローカルの MCP Inspector は Cognito のログインを省き、実際の SSM と接続先にアクセスします。
検証用の接続先と SSM パラメーターを使ってください。
`.env` の `LOCAL_SUB` に検証用の利用者 ID を、`LOCAL_SCOPES` に操作スコープの短い名前を空白区切りで指定します（例 `LOCAL_SCOPES="mcp.read mcp.write"`）。

```bash
docker compose run --rm -p 5173:5173 app npm run inspect
```

## ライセンス

MIT
