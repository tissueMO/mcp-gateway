<div align="center">
  <img src="assets/icon.png" alt="MCP Gateway" width="160" height="160" />
  <h1>MCP Gateway</h1>
</div>

ChatGPT や Gemini などの AI エージェントから、家庭用アプリを操作するための MCP ゲートウェイです。
AI エージェントに許可する操作は Cognito のカスタムスコープだけで管理します。

## 仕組み

```mermaid
flowchart LR
    ChatGPT --> Cognito
    Gemini --> Cognito
    ChatGPT --> API["API Gateway"]
    Gemini --> API
    API -->|"認証済みの POST /mcp"| Lambda
    Lambda -->|"汎用接続先と買い物用トークンを取得"| SSM
    Lambda --> Shopping["買い物リスト"]
    Lambda --> Other["許可した API"]
```

API Gateway が Cognito のアクセストークンと共通スコープ `mcp.access` を検証します。
利用者が異なっても、スコープが同じなら使えるツールは同じです。
ツールの一覧取得時と実行時には、アクセストークンに含まれる操作別のスコープを確認します。
共通スコープだけではツールを使えません。

認証なしで利用できるのは、稼働状況を返す `GET /`、認証先を案内する Discovery、アイコン、CORS のプリフライトです。
ツールの監査ログにはリクエスト ID、利用者 ID、許可を確認できたツール名、結果、処理時間だけを記録します。

## ツール一覧

| 操作 | ツール名 | 操作スコープ | 実装 |
| --- | --- | --- | --- |
| 任意API呼び出し | `call_api` | `api.call` | [call-api.ts](src/tools/call-api.ts) |
| 未購入商品の一覧取得 | `shopping_list_items` | `shopping.read` | [shopping.ts](src/tools/shopping.ts) |
| 商品の追加 | `shopping_add_item` | `shopping.add` | [shopping.ts](src/tools/shopping.ts) |
| 購入確定 | `shopping_complete_items` | `shopping.complete` | [shopping.ts](src/tools/shopping.ts) |

[ツールの登録一覧](src/tools/index.ts) と [共通インターフェース](src/tools/tool.ts) は Lambda とローカルサーバーで共用します。

### 任意API呼び出し（`call_api`）

登録した接続先ごとに、許可する HTTP メソッドと相対パスの組を `routes` で指定します。
`"routes": "*"` を指定した接続先では、外部スキルが下表のメソッドと相対パスを選べます。
パスはクエリーを除いて完全一致で照合します。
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
| `SHOPPING_BASE_URL` | 買い物用プロキシーの HTTPS ベース URL（CloudFormation の `ShoppingBaseUrl`） |
| `SHOPPING_PARAMETER_NAME` | 買い物リストの専用トークンを保存する SSM パラメーター名 |
| `SAM_S3_BUCKET` | 配備用に作成した S3 バケットの名前 |

### SSM に登録する値

AWS Systems Manager（SSM）パラメーターストアに次の2件を用意し、`/` で始まる名前をそれぞれの環境変数に指定します。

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

`shopping-proxy.yaml` は既存の HTTP API に一覧取得、追加、購入確定の3ルートを追加します。
`ShoppingListProxy` がパスとメソッドを保ったまま、VPC 内の nginx へ転送します。
API Gateway のルート認証は `NONE` です。
専用トークンの照合は買い物アプリが行うため、公開前にトークンなしの要求が拒否されることを確認してください。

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
docker compose run --rm app sam validate --lint -t shopping-proxy.yaml
docker compose run --rm app sam build -t shopping-proxy.yaml --build-dir .aws-sam/shopping-proxy
```

TypeScript の書式は `docker compose run --rm app npm run format` で整えます。

### AWS への配備

プロキシーは MCP Gateway と別のスタックに先に配備します。
`ProxyApiId` に既存の HTTP API の ID、`SubnetIds` にサブネット ID のカンマ区切りリスト、`SecurityGroupId` に Lambda 用セキュリティグループの ID を指定します。
`ShoppingOrigin` には VPC 内の nginx のオリジンを指定します（例 `http://home.internal`）。
自動デプロイが有効な API ではルート作成時に公開されます。

```bash
docker compose run --rm app sam deploy \
  --template-file .aws-sam/shopping-proxy/template.yaml \
  --stack-name shopping-list-proxy --capabilities CAPABILITY_IAM \
  --s3-bucket '<配備用バケット>' --confirm-changeset \
  --parameter-overrides ProxyApiId='<API ID>' SubnetIds='<サブネットIDの一覧>' \
    SecurityGroupId='<セキュリティグループID>' ShoppingOrigin='<内部オリジン>'
```

プロキシー経由の一覧取得で、トークンなしなら 401、正しいトークンなら 200 が返ることを確認します。
次のコマンドで MCP Gateway を配備します。
配備先と設定値を確認してから実行してください。

```bash
docker compose run --rm app npm run deploy
```

SAM は両アプリクライアントで表の4操作を要求できるように設定します。
要求できる操作をクライアント別に絞るには、該当する `AllowedOAuthScopes` から不要な操作を外してください。

## AI エージェントの接続

各エージェントには SAM の出力 `CustomDomainUrl` を MCP サーバー URL として指定します。
認証方式は OAuth 2.0 の認可コードフローです。
`DiscoveryUrl` で認可先を確認できます。
トークンの取得先は `OAuthTokenEndpoint` です。
共通スコープと必要な操作スコープを、空白で区切って要求します。
各スコープの先頭に `https://<DOMAIN_NAME>/` を付けます。
権限を変更したら、各エージェントで再認可してください。

### ChatGPT

ChatGPT のリダイレクト URI が `CHATGPT_CALLBACK_URL` の値と一致することを確認してください。
ChatGPT に設定するのは、SAM が出力した `ChatGptClientId` と、対応する Cognito アプリクライアントのシークレットです。

一覧取得だけを要求する例です。

```text
https://<DOMAIN_NAME>/mcp.access https://<DOMAIN_NAME>/shopping.read
```

### Gemini

Gemini のリダイレクト URI が `GEMINI_CALLBACK_URL` の値と一致することを確認してください。
Gemini に設定するのは、SAM が出力した `GeminiClientId` と、対応する Cognito アプリクライアントのシークレットです。

全ツールを要求する例です。

```text
https://<DOMAIN_NAME>/mcp.access https://<DOMAIN_NAME>/api.call https://<DOMAIN_NAME>/shopping.read https://<DOMAIN_NAME>/shopping.add https://<DOMAIN_NAME>/shopping.complete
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
`.env` の `LOCAL_SUB` に検証用の利用者 ID を、`LOCAL_SCOPES` に操作スコープの短い名前を空白区切りで指定します（例 `LOCAL_SCOPES="shopping.read shopping.add"`）。

```bash
docker compose run --rm -p 5173:5173 app npm run inspect
```

## ライセンス

MIT
