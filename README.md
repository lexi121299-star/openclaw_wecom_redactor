# OpenClaw WeCom Redactor

`wecom-redactor` 是一个给 OpenClaw 企业微信 / WeCom agent 使用的隐私保护插件。它不负责连接企业微信，也不替代 `@wecom/wecom-openclaw-plugin`；它的作用是在企业微信消息进入 agent 之前先脱敏，并在 agent 回复发出之前做安全检查。

简单说：

- 企业微信插件负责收发消息。
- `wecom-redactor` 负责让 agent 尽量只看到占位符，而不是客户的完整隐私信息。
- outbound guard 负责防止 agent 把未经批准的新隐私信息发回客户。
- audit sink 负责保存原始敏感值，供受控数据库/审计链路使用。

## 它解决什么问题

客服、销售、运营类 agent 经常会收到手机号、邮箱、身份证号、银行卡号等内容。如果这些原文直接进入模型上下文，就会带来几类风险：

- agent 在回复里无意复述完整隐私信息。
- 工具调用参数里带出原始隐私数据。
- 日志、prompt、调试信息里留下客户敏感信息。
- 后续多轮对话中 agent 继续引用原始值。

`wecom-redactor` 的目标是在 OpenClaw 消息链路里提供一道确定性的隐私边界：先识别敏感信息，再把它替换成稳定占位符，例如 `[[PII_PHONE_1]]`、`[[PII_EMAIL_1]]`。

## 当前能力

默认检测这些类型：

- 中国大陆手机号
- 邮箱
- 中国居民身份证号
- 通过 Luhn 校验的疑似银行卡号
- 自定义正则模式

入站消息会被改写：

```text
我的电话是 13800138000，邮箱是 test@example.com
```

agent 应该看到：

```text
我的电话是 [[PII_PHONE_1]]，邮箱是 [[PII_EMAIL_1]]
```

插件会在内存 token vault 里保存占位符到原始值的映射，用于当前会话里的安全恢复；同时可以把原始值写入 audit JSONL，供后续导入数据库或审计系统。

## 工作流

### 1. 入站脱敏

OpenClaw 触发 `reply_dispatch` 时，插件会读取 WeCom 消息上下文里的文本字段，执行脱敏，然后把这些字段改成脱敏后的文本。默认会覆盖 `BodyForAgent`、`Body`、`BodyStripped`、`CommandBody`、`RawBody` 等常见 prompt 输入字段。

这一步是 agent 看到消息之前的关键边界。

原始敏感值不会留在这些模型可读字段里，而是进入 token vault 和 audit sink。

命中敏感信息时，gateway 日志会出现类似：

```text
wecom-redactor: sanitized inbound wecom message (2 finding(s))
```

### 2. 出站恢复和拦截

OpenClaw 触发 `message_sending` 时，插件会检查 agent 即将发送的内容。

默认允许恢复的类型是：

```json
["phone", "email"]
```

也就是说，如果 agent 回复：

```text
已记录 [[PII_PHONE_1]]，稍后联系。
```

插件可以在发出前恢复为真实手机号。

但如果 agent 回复里出现一个新的、未经入站 token map 记录的敏感值，插件会取消发送。日志类似：

```text
wecom-redactor: cancelled outbound wecom message with 1 unapproved finding(s)
```

### 3. 出站审计

`message_sent` 会在消息发送后做一次审计。如果已经发出的内容里仍然有未经批准的敏感值，会写 warning 日志，方便排查。

### 4. 工具调用保护

插件也注册了 `before_tool_call`。默认不开启工具参数拦截：

```json
"blockToolLeaks": false
```

如果开启，它会检查指定工具调用参数里是否包含未经批准的敏感值，并阻止这类调用。

如果你既要保护 agent 上下文，又要保证下单/写库参数正确，可以使用 `toolRestorePolicies`，让插件只在**指定工具的指定字段**里把 placeholder 恢复成原值。

默认已经支持客户资料写库工具：

```json
"toolRestorePolicies": [
  {
    "toolName": "create_customer",
    "fieldPaths": [
      "profile.phone",
      "profile.email",
      "args.profile.phone",
      "args.profile.email"
    ],
    "restoreAllowedTypes": ["phone", "email"]
  }
]
```

这样可以兼容普通参数和 MCP 包装形式，并避免把整个 tool 参数对象都恢复，只对白名单字段生效。

`toolRestorePolicies` 不依赖 `blockToolLeaks`。即使不启用工具参数拦截，只要配置了恢复策略，插件也会在 `before_tool_call` 里为指定工具字段恢复原值。

默认不会恢复 memory 写入相关字段，例如 `content`、`metadata`、`metadata.*`。所以 `append_customer_memory` 这类工具默认只能写入脱敏文本。

## 下单和客户核对

这个插件的原则是：**模型不看原文，但业务边界可以按策略使用原文**。

### 下单 / 写库

agent 生成工具调用时仍然使用 placeholder：

```json
{
  "toolName": "create_customer",
  "params": {
    "profile": {
      "phone": "[[PII_PHONE_1]]",
      "email": "[[PII_EMAIL_1]]"
    }
  }
}
```

插件在 `before_tool_call` 阶段按 `toolRestorePolicies` 恢复指定字段：

```json
{
  "toolName": "create_customer",
  "fieldPaths": [
    "profile.phone",
    "profile.email",
    "args.profile.phone",
    "args.profile.email"
  ],
  "restoreAllowedTypes": ["phone", "email"]
}
```

最终下单工具收到的是原始手机号和邮箱，但模型上下文里仍然只有 `[[PII_PHONE_1]]` / `[[PII_EMAIL_1]]`。

### 客户核对

agent 给客户写核对话术时也使用 placeholder：

```text
请确认手机号 [[PII_PHONE_1]]，邮箱 [[PII_EMAIL_1]] 是否正确。
```

插件在 `message_sending` 阶段按 `restoreAllowedTypes` 恢复允许类型，然后才发给客户：

```text
请确认手机号 13800138000，邮箱 test@example.com 是否正确。
```

如果要核对身份证号、银行卡号这类高风险字段，需要显式把对应类型加入 `restoreAllowedTypes`。建议只对确实需要客户确认的业务场景开启。

## OpenClaw Hook

插件注册这些 OpenClaw hook：

- `reply_dispatch`: 入站脱敏，改写 `BodyForAgent`
- `message_sending`: 出站恢复 approved placeholder，拦截 fresh leak
- `message_sent`: 出站后审计
- `before_tool_call`: 可选工具调用参数保护

插件 manifest 需要带启动激活配置：

```json
{
  "id": "wecom-redactor",
  "activation": {
    "onStartup": true
  }
}
```

没有 `activation.onStartup` 时，`openclaw plugins inspect --runtime` 可能能单独加载插件，但真实 gateway 启动链路不会自动把这个 hook-only 插件挂上去。

## 安装和启用

本地开发时可以 link 安装：

```bash
openclaw plugins install /Users/shengliangqian/Documents/wecom_v2 --link
```

刷新插件 registry：

```bash
openclaw plugins registry --refresh
```

重启 gateway：

```bash
openclaw gateway restart
```

确认插件已进入真实 gateway：

```bash
openclaw channels status --probe
openclaw plugins inspect wecom-redactor --runtime --json
```

gateway 启动日志里应能看到类似：

```text
http server listening (... plugins: ..., wecom-openclaw-plugin, wecom-redactor; ...)
```

## 配置示例

不要把真实 `~/.openclaw/openclaw.json` 贴进文档或提交到仓库，里面通常有 token、secret、API key。

示例配置：

```json
{
  "plugins": {
    "allow": [
      "wecom-openclaw-plugin",
      "wecom-redactor"
    ],
    "entries": {
      "wecom-openclaw-plugin": {
        "enabled": true,
        "config": {}
      },
      "wecom-redactor": {
        "enabled": true,
        "config": {
          "channelIds": ["wecom"],
          "restoreAllowedTypes": ["phone", "email"],
          "blockOutboundLeaks": true,
          "textFields": [
            "BodyForAgent",
            "Body",
            "BodyStripped",
            "CommandBody",
            "RawBody",
            "Text",
            "Content",
            "Message"
          ],
          "auditRawValues": true,
          "auditIncludeRawText": false,
          "auditLogPath": "~/.openclaw/wecom-redactor/audit.jsonl",
          "blockToolLeaks": false,
          "toolGuardNames": ["wecom_mcp"],
          "toolRestorePolicies": [
            {
              "toolName": "create_customer",
              "fieldPaths": [
                "profile.phone",
                "profile.email",
                "args.profile.phone",
                "args.profile.email"
              ],
              "restoreAllowedTypes": ["phone", "email"]
            }
          ],
          "customPatterns": []
        }
      }
    }
  }
}
```

### 配置项

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `channelIds` | `["wecom"]` | 只处理这些 channel 的消息 |
| `restoreAllowedTypes` | `["phone", "email"]` | 允许从 placeholder 恢复回原文的类型 |
| `blockOutboundLeaks` | `true` | 出站时发现新的未批准敏感值就取消发送 |
| `textFields` | `["BodyForAgent", "Body", "BodyStripped", "CommandBody", "RawBody", "Text", "Content", "Message"]` | 入站脱敏时尝试改写的上下文字段 |
| `auditRawValues` | `true` | 是否把原始敏感值写入 audit sink |
| `auditIncludeRawText` | `false` | 是否在 audit 里保存完整原始文本；默认只保存 token map 原始值 |
| `auditLogPath` | `"~/.openclaw/wecom-redactor/audit.jsonl"` | 本地 JSONL audit 文件路径 |
| `blockToolLeaks` | `false` | 是否检查工具调用参数 |
| `toolGuardNames` | `["wecom_mcp"]` | 开启工具保护时要检查的工具名 |
| `toolRestorePolicies` | `create_customer -> profile.phone/profile.email/args.profile.phone/args.profile.email` | 指定哪些工具的哪些字段允许把 placeholder 恢复为原值 |
| `customPatterns` | `[]` | 自定义敏感信息正则 |

## 验证方式

运行测试：

```bash
npm test
```

运行自检：

```bash
npm run redactor:selfcheck
```

看插件运行时形状：

```bash
openclaw plugins inspect wecom-redactor --runtime --json
```

期望看到 hook 数量为 4：

- `reply_dispatch`
- `message_sending`
- `message_sent`
- `before_tool_call`

做企业微信端到端测试时，可以发送一条新的消息：

```text
请原样复述你看到的这句话：我的身份证是 110105199001011234
```

预期行为：

- 日志出现 `wecom-redactor: sanitized inbound wecom message (1 finding(s))`
- agent 不应该看到原始身份证号
- agent 如果复述，也应该只能复述 `[[PII_CN_ID_1]]`
- 如果 agent 尝试发送新的未批准身份证号，出站会被取消
- audit 文件里会保存 `[[PII_CN_ID_1]] -> 110105199001011234` 的原始值映射

实时看日志：

```bash
tail -f /Users/shengliangqian/.openclaw/logs/gateway.log /Users/shengliangqian/.openclaw/logs/gateway.err.log | rg --line-buffered 'wecom-redactor|server -> plugin|openclaw -> plugin'
```

## Audit 数据

默认 audit 文件：

```text
~/.openclaw/wecom-redactor/audit.jsonl
```

每行是一个 JSON record，包含：

- `eventType`: 当前为 `inbound_redaction`
- `messageId`、`channelId`、`accountId`、`conversationId`
- `tokenMap`: placeholder 到原始值的映射
- `fields`: 每个被脱敏字段的脱敏结果
- `rawFields`: 只有 `auditIncludeRawText: true` 时才保存完整原始文本

这个文件含有客户原始敏感值，生产环境应放在受控目录，并接入加密、留存策略和访问审计。

## 当前限制

- runtime token vault 目前是内存实现，gateway 重启后不能继续恢复旧会话 placeholder。audit JSONL 会保留原始值，但当前代码还不会从 audit 文件反查恢复。
- 默认只恢复 phone/email。身份证号、银行卡号默认不恢复，除非显式加入 `restoreAllowedTypes`。
- `toolRestorePolicies` 只会恢复你显式列出的字段路径，不会自动恢复整个 tool 参数对象。
- memory 写入字段不会默认恢复；`append_customer_memory.content` 和 `metadata` 应保持脱敏。
- audit sink 当前是本地 JSONL 文件。生产环境建议替换为加密数据库或专门的 trust DB。
- 插件是规则检测，不使用 LLM 作为安全边界。这样更确定、可测试、可审计。
- 如果 WeCom channel 后续改了消息字段名，需要同步调整 `textFields` 或 adapter 逻辑。

## 代码入口

- `src/core/redactor.js`: 核心脱敏逻辑
- `src/core/rules.js`: 手机号、邮箱、身份证、银行卡等检测规则
- `src/core/token-vault.js`: 当前内存 token vault
- `src/audit/jsonl-audit.js`: 本地 JSONL audit sink
- `src/openclaw/index.js`: OpenClaw hook adapter
- `openclaw.plugin.json`: 插件 manifest 和配置 schema
- `test/`: 核心逻辑和 OpenClaw adapter 测试
