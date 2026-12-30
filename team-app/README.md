# 公司内部知识服务

微信、电脑 Agent 和未来的内部小程序共用一个知识服务。所有入口只供公司内部员工使用，每次读取、保存、生成答案都检查当前公司、品牌、门店和岗位权限。

本版实现后端、组织管理页面、接入 SDK 和企业微信适配器，不包含小程序页面。已有试点环境单独完成升级、组织初始化、首位负责人审核及微信身份绑定；克隆仓库不会包含这些运行数据或真实凭据。部署与待验收现状见 [Kimi 接手说明](../KIMI_HANDOFF.md)。原有 SQLite 数据、默认库 ID、作者和授权保留，旧库不会自动归入某家公司。

## 12 家门店应该怎样组织

把它理解为有门禁的档案室：微信、小程序和 Agent 是不同入口，进入后访问同一份资料。

```mermaid
flowchart TB
  W[企业微信 / 微信插件] --> Q[验签、持久队列、员工身份桥接]
  A[电脑 Agent] --> S[员工设备登录 + Skill / SDK]
  M[未来品牌内部小程序] -. wx.login + SDK .-> API
  Q --> API[统一知识服务 /api/v1]
  S --> API
  API --> ACL[公司成员 + 岗位 + 应用范围上限]
  ACL --> R[原始记录、作者、时间和修订]
  ACL --> C[个人对话与持久请求]
  R --> I[全文 / 可选向量检索]
  R --> T[经确认的事项和状态历史]
  I --> L[有限预算的模型问答]
  T --> L
  L --> E[带来源和覆盖限制的回答]
```

建议第一阶段建一家真实公司，下面建立真实品牌和 12 家真实门店。每家店至少两个范围：“员工协作”和“店长管理”；另建公司公共资料和负责人资料。装修、培训、采购、维修等放入范围内的事项，不必为每条消息建立知识库。

| 身份 | 默认可读取 | 默认可录入 |
| --- | --- | --- |
| 店员 | 本店员工范围、所属品牌员工资料、公司公共资料 | 本店员工范围 |
| 店长 | 本店员工及管理范围、所属品牌员工资料、公司公共资料 | 本店员工及管理范围 |
| 品牌负责人 | 本品牌各店员工和管理范围、公司公共资料 | 本品牌员工和管理范围 |
| 公司负责人 | 本公司全部有效范围 | 本公司全部有效范围 |
| 平台管理员 | 组织和账号配置；业务资料需另外授予公司身份 | 同左 |

入口上限还会进一步收窄权限。公司负责人进入胡叨叨品牌小程序，也只能读取该品牌的范围；公司总部或其他品牌资料应通过公司级入口查询。品牌入口不会自动获得公司公共范围，可在品牌范围内另行发布经过批准的公共资料副本。

同店员工范围中的资料由本店所有获准成员共享，目前没有范围内“仅本人可见”。工资、人事等应放入独立管理/负责人范围。保密级别由管理员建立范围，员工选择保存位置，模型不会擅自改变保密级别。

平台管理员可在 `/admin` 追加 reader/writer 例外授权，接收人必须仍是公司有效成员。例外可扩大岗位权限，应审慎授予；撤销例外后恢复岗位权限，不代表显式禁止。writer 能更改自己的记录，不能改写他人的原始记录。

## 为什么保留现有内核

现有原始记录、版本纠错、事项、全文检索和可选向量检索可以继续使用。关键改动是将身份与权限集中到内核，让所有入口共用，而不是分别建立微信知识库和小程序知识库。

数据按用途区分：

1. **原始记录**：员工实际说了什么、谁说的、什么时候发生、什么时候录入，是可追溯来源。
2. **事项状态**：例如“二店冷柜维修”，有状态、责任人、截止时间和来源。AI 只生成待确认草稿，员工确认后才提交；直接聊天保存原文不会自动产生已确认事项。
3. **检索索引**：帮助找到相关原文。必须先授权，再检索，索引本身不能授予权限。
4. **个人对话和回答**：属于具体员工及具体入口。引用带版本，资料或权限变化后旧回答失效，需要重新查；回答不是新的事实来源。

发生时间和录入时间分别保存。旧模式按有效事件的发生时间推导当前事项状态；启用[生效知识模式](#生效知识与旧库回填)后，适用条件相同的事实和事项状态按存入顺序取最新有效内容。

现阶段选择“全文 + 可选向量混合检索 + 经确认事项 + 有来源问答”。图谱以后可用于供应商、设备、项目与门店的复杂关系，不能代替权限或事实来源。微软 [GraphRAG 官方索引方法](https://microsoft.github.io/graphrag/index/methods/)解释了各方法的成本差异，初期不必先做高成本全量图谱。

未来正式向多家公司提供服务时，可迁移 PostgreSQL 并加数据库行级权限作为第二道边界，参见 [PostgreSQL 官方文档](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)。当前是 SQLite + 应用层逻辑隔离，未实现 PostgreSQL、数据库行级隔离、租户独立密钥或多机部署。

## 启动及第一次设置

需要 Node >=22.19 和 npm，在仓库根目录执行：

```bash
npm ci
node team-app/src/server.mjs bootstrap-admin
npm run dev
```

初始化交互输入姓名、邮箱、密码，密码不回显，至少 12 字符；已有管理员时拒绝重复初始化。密码使用随机盐 scrypt。初始管理员不自动获得业务阅读权。

服务默认只监听 `127.0.0.1:5181`。推荐按以下顺序试点：

1. 在 `/account` 登录管理员，在 `/organization` 创建公司，页面会将创建人设为公司负责人。
2. 创建实际品牌，批量粘贴门店名，每行一家，自动建立每店员工和管理范围。重复提交跳过已建门店和同名范围。
3. 公司负责人进入 `/approvals`，创建邀请链接给品牌负责人；对方打开 `/join#invite=…` 注册、填写信息并申请岗位，由公司负责人核实后批准。
4. 品牌负责人邀请并审核本品牌店长，店长邀请并审核本店店员。通过审核后自动批准待审账号、加入公司、分配岗位，无须人工抄员工编号。上级可代审下级，申请人不能审核自己。邮箱尚未自动验证，审核人仍需核实真实员工身份。
5. 建立公司公共和负责人资料范围，先用两家店的非敏感资料演练保存、查询、纠错、撤回和跨店拒绝，再逐步放开 12 家店。
6. 登记企业微信入口，配置服务器桥接凭据，核实并绑定企业微信 UserID，完成后启用入口。

### 员工自助申请与逐级审核

首次公司负责人由管理员在组织页初始化，不能自行注册成老板。公司负责人可以发全公司邀请，也能限定品牌或门店；品牌负责人只发本品牌店员/店长邀请，店长只发本店店员邀请。邀请默认 7 天有效，最多 30 天，可撤销。链接只用于选择组织和提交申请，不直接授予权限；系统不公开列出其他公司的组织与员工。邀请凭据仅在创建时展示，数据库只保存哈希，链接不要公开发布。

员工打开邀请链接后填本人姓名、邮箱、密码，选择获准品牌、门店和申请岗位；已注册员工直接登录。提交后能查看进度、审核说明或撤销待审申请；待审时不能读写公司知识库。审核人进入 `/approvals` 只看到自己有权审核的申请，核实后通过或拒绝。拒绝不会禁用申请人已有的其他公司身份。审核采用当前岗位权限，撤职、离职或停用门店后立即失去审核能力。

同一公司只保留一份待审申请；重复提交相同岗位返回原申请，变更岗位先撤销再提交。已通过的岗位不能由本人任意改店或升职。同店店员升店长仍需品牌负责人批准；调店、兼任多店或重新启用离职成员，由公司负责人在 `/organization` 核实并调整旧岗位，避免保留不应继续访问的门店权限。失效/撤销邀请阻止新申请，已提交申请仍由当前有权负责人审核。

本次提供网页申请、审核和 SDK/API；企业微信 UserID、小程序 OpenID 的可信绑定仍单独核实，不能凭自填名字或邮箱认领他人的微信身份。`/admin` 和 `/organization` 保留管理员处理例外、停用账号和调岗的入口。

组织页可停用公司、品牌、门店、知识范围、应用和身份绑定。离职要停用公司成员或账号，不能只改名字。停用成员会清除岗位与例外授权并撤销接入会话，重新入职需要重新授权；撤销岗位也会撤销本公司接入会话。关闭公司/品牌/范围阻止当前访问，不删除原记录。公司停用后需平台管理员恢复，页面只向平台管理员显示公司停用按钮。

远程部署设置 `TEAM_PUBLIC_URL=https://kb.example.test`，通过 HTTPS 反向代理；需要容器监听可设 `TEAM_HOST=0.0.0.0`，内部端口只允许代理访问，保留 Host 并配置入口限流。普通会话空闲 30 天、最长 90 天；应用会话 1 小时，都可撤销。模型处理期间与返回前会重新检查权限。

仅本机实验可使用 `TEAM_LOCAL_VALIDATION=1 npm run dev`，旧接口共用验证作者；不适用于公司部署，新 `/api/v1` 仍要求员工登录。

## 企业微信和电脑 Agent

企业微信部署见 [采集服务说明](../kb-system/README.md)。收到消息后验签、解密、校验企业和应用，以 MsgId 持久入队，再按绑定员工调用统一聊天服务。“进入队列”不等于“已保存”，最终另发结果。

发送 `范围` 查看权限，`/范围 完整编号或名称` 选择保存或查询范围，`/范围 全部` 恢复公司内授权范围汇总。聊天保存时按内容关键词（门店名、品牌名）和岗位归属自动推导一个可写范围直接保存，不再要求员工先选范围；回执告知落点，回复 `换到 XX` 可把最近一条记录改存到其他可写范围。只有一个可写范围（如店员）时保存零打扰。负责人级范围绝不自动选中，仍需显式选择。不会广播保存到多家店。图片、附件、未转写语音不会以占位符冒充已收录。

电脑端继续使用 [Skill](skill/SKILL.md) 和 [客户端](scripts/knowledge.mjs)：

```bash
node team-app/scripts/knowledge.mjs login --url https://kb.example.test --wait
node team-app/scripts/knowledge.mjs whoami
node team-app/scripts/knowledge.mjs search-all --query '冷柜维修进展'
node team-app/scripts/knowledge.mjs chat-save --text '一店冷柜已修复，今晚复查' --idempotency '<本次唯一标识>'
node team-app/scripts/knowledge.mjs state
```

员工在浏览器确认本人设备后，`--wait` 自动领取凭证并记住默认范围；凭证保存在 macOS 钥匙串或 Windows 凭据管理器，不在配置文件或命令参数中；Linux 自动凭据适配尚未实现。Agent 名称和应用密钥不能赋予员工权限。`search-all` 自动汇总当前员工在公司内的已授权范围，`chat-save` 通过统一对话接口按关键词和岗位自动推导可写范围保存；也可通过 `use-scope --scope '<范围ID>'` 固定单范围操作。如需对接远程 MCP 客户端（如腾讯 WorkBuddy），见下方「远程 MCP 接入」。

### Gemini 网页端只读接入

服务端启用 HTTPS 的 `TEAM_PUBLIC_URL` 和 `TEAM_GEMINI_OAUTH=1`，反向代理须转发 `/.well-known/`、`/oauth/`、`/api/auth/` 和 `/mcp/gemini`。默认关闭，免鉴权验证模式不可启用。服务启动时自动创建授权相关表。

1. 在 [Gemini 连接器](https://gemini.google.com/customize/connectors) 中选择 Create custom app，URL 填写 `https://kb.example.test/mcp/hudaodao`（将示例域名换成实际域名；原有 `/mcp/gemini` 路径继续兼容）。客户端自动注册，凭据字段留空。若没有入口，检查 [Google 的账号和地区要求](https://support.google.com/gemini/answer/17209137)。
2. 核对域名及数据共享提示，在知识服务页面登录已获批的员工账号，查看可读范围并确认。只接受自己刚从 Gemini 发起的授权请求。
3. 在对话框输入 `@胡叨叨知识库` 选择该连接器，尝试“查询冷柜维修进展，并列出来源和时间”。可查询授权范围、知识、事项、Wiki 和原文。查询结果会发送给 Google，注意公司对外部模型的资料使用规定。

专用接口支持 MCP 2025-11-25、OAuth 授权码和 S256 PKCE。访问令牌有效期 8 小时，刷新后旧访问令牌失效，刷新令牌在会话有效期内保持稳定以兼容客户端重试与并发续期。设备会话空闲 30 天或最长 90 天后须重新授权。在 Gemini 里断开关联，或由管理员在 `/admin` 的「已登录设备」中撤销「Gemini（只读）」。撤销不能收回已发送的内容。原有 `/mcp` 凭据和 Gemini 令牌不能互用。

### 统一单库与双层标签权限召回

所有业务线（门店运营、研发文档、经营日报、公共 SOP、高管机密）可统一存入同一个知识库，不再需要维护物理隔离的多个知识库进程。检索与问答遵循**「先按权限标签过滤，再统一排序召回」**原则：

- **权限标签（`access_tags`）**：决定谁能召回和写入每条记录，支持一条记录同时挂载多个权限标签（例如双店共享通知同时挂载两家门店员工标签）。
  - **组织岗位自动派生**：现有公司、品牌、门店及范围自动映射为 `scope:<范围ID>` 权限标签，既有岗位权限和历史记录零迁移无缝生效。
  - **自定义权限标签**：公司负责人或平台管理员可在 `/organization` 的「06 · 权限标签与自定义授权」或通过 `/api/v1/admin/tags` 自由创建自定义标签（如 `rd` 研发、`hq-exec` 高管机密、`finance` 财务），并按员工授予 `reader`/`writer` 或随时撤销。标记为机密（`sensitive`）的标签绝不在自动写入推导中被误选；品牌/门店受限应用入口与联邦身份不能突破上限读取公司级自定义标签；员工移出公司时自动清除自定义标签授权。
- **业务分类标签（`topic_tags`）**：自由主题标签（如 `经营日报`、`客诉预警`、`制度SOP`、`研发`），用于在检索时按 `topic_match: any|all` 过滤与归类，**绝不放宽权限边界**。
- **统一入口支持**：
  - HTTP API：`GET /api/v1/tags`、`GET/POST /api/v1/admin/tags`、`POST /api/v1/records/tags`（记录改标）；`POST /api/v1/search`、`POST /api/v1/records`、`POST /api/v1/get-records` 在不传 `scope_id`/`scope_ids` 时自动走统一单库标签模式（仍完全兼容原有 `scope_id`/`scope_ids` 调用）。
  - MCP（WorkBuddy `/mcp` 与 Gemini 只读 `/mcp/gemini`）：`knowledge_scopes` 返回全部已授权的 `access_tags` 与可见 `topic_tags`；`knowledge_search` 默认跨全部已授权权限标签统一排序召回，支持 `access_tags`、`topic_tags`、`topic_match` 参数；`knowledge_save` 支持 `access_tags` 与 `topic_tags`；`knowledge_get_records` 支持省略 `scope_id` 跨库按权限展开。
  - CLI：`knowledge.mjs tags`、`knowledge.mjs search-all --query '...' --access-tags ... --topic-tags ...`、`knowledge.mjs save --text '...' --access-tags ... --topic-tags ...`、`knowledge.mjs retag --id ... --access-tags ... --topic-tags ...`。

#### 离线合并旧分库到统一主库

如需将历史独立部署的门店分库 SQLite 合并进统一主库，可先停服并做好 SQLite 一致性备份（含 WAL），再用 [merge-store-kb.mjs](scripts/merge-store-kb.mjs)（核心库 [kb-merge.mjs](src/kb-merge.mjs)）先预演再执行：

```bash
# 1. 只读预演（不修改任何数据库，输出映射标签与统计）
node team-app/scripts/merge-store-kb.mjs \
  --target /path/to/main/team.sqlite \
  --source /path/to/legacy-store/store.sqlite \
  --tag-existing-scope <旧研发范围ID>=rd:研发:研发

# 2. 确认预演结果无误后加 --apply 正式执行（幂等，重复执行不会产生重复记录）
node team-app/scripts/merge-store-kb.mjs \
  --target /path/to/main/team.sqlite \
  --source /path/to/legacy-store/store.sqlite \
  --tag-existing-scope <旧研发范围ID>=rd:研发:研发 \
  --apply
```

脚本仅迁入有效（未撤回/未删除）记录，按源范围自动或通过 `--mapping` JSON 映射为对应权限标签与业务标签，保留原始作者名称（不为其开通登录账号）与发生/录入时间，并在事务前后执行 `PRAGMA integrity_check` 与外键校验。

### 远程 MCP 接入（WorkBuddy）

知识服务在现有 HTTP 端口上挂载标准 **MCP Streamable HTTP** 端点 `POST /mcp`（JSON-RPC 2.0，支持协议版本 `2025-03-26` 与 `2024-11-05`），通过 `Authorization: Bearer <token>` 复用现有员工会话与范围权限，**不暴露** `/admin` 或 `/onboarding` 等管理接口。

默认暴露的 4 个核心工具（紧凑 JSON 输出，大幅节省上下文 Token）：

- `knowledge_search`：跨授权范围统一检索知识（默认最多返回 8 条，≤400 字短记录直接返回原文，长记录返回围绕命中关键词截取的紧凑片段并标注 `truncated: true` 与 `text_length`；明确需要直接读取完整原文时传 `include_full_text: true`）。
- `knowledge_get_records`：按记录 ID 列表精准展开完整原文。
- `knowledge_save`：沉淀有复用价值的业务洞察、门店经验、规则/价格/时间变更、重要决策与工作进展（未传 `access_tags` / `scope_id` 时按关键词与岗位自动推导落点）。协议 `instructions` 与工具描述内置了“个人记忆 vs 团队知识库”边界：个人偏好、寒暄闲聊、一次性碎碎念交给宿主 Agent 自身长期记忆，不写入团队库。
- `knowledge_scopes`：查看当前账号身份、已授权的权限标签（`access_tags`）、可见业务主题标签（`topic_tags`）及知识范围状态。

历史工具 `knowledge_state` 与 `knowledge_wiki` 默认从 `tools/list` 隐藏以减少提示词占用（如确需暴露可设环境变量 `TEAM_MCP_LEGACY_TOOLS=1`）；底层 `tools/call` 仍保持静默兼容，已登录客户端无需重新登录即可平滑同步。

最小配置步骤（以 WorkBuddy 为例）：

1. 在服务端为已批准账号签发可撤销 MCP Token（试点期如暂不区分门店隔离，可直接为公司 `owner` 账号签发；后续恢复分店隔离时换为各门店普通员工 Token 即可，服务端无需改动）：

```bash
node team-app/src/server.mjs create-mcp-token --email owner@example.test --label WorkBuddy
```

2. 在 WorkBuddy 桌面端「专家·技能·连接器 → 连接器 → 自定义连接器」或 `~/.workbuddy/mcp.json` 中添加（远程地址须通过 HTTPS 反向代理）：

```json
{
  "mcpServers": {
    "shared-knowledge": {
      "type": "streamable-http",
      "url": "https://kb.example.test/mcp",
      "headers": {
        "Authorization": "Bearer <上面签发的Token>"
      }
    }
  }
}
```

3. 重启或刷新 WorkBuddy，在连接器管理页点击**「信任/启用」**即可在桌面端与已绑定的手机/小程序端使用；如需撤销访问，在 `/admin` 的「已登录设备」中撤销对应会话即可立即失效。

### 定时经营数据同步

通过 [sync-business-data.mjs](scripts/sync-business-data.mjs)（核心库 [business-sync.mjs](src/business-sync.mjs)）可按日定时将外部经营数仓 SQLite（营收、订单、渠道、餐段、畅销菜、退赠异常、评价诊断、未来 7 天预测）与业务运营库 SQLite（采购单、已过账收货与供应商、库存结存与日消耗、正式盘点、菜品毛利基线与报价变动）以只读方式聚合为精简滚动摘要，并经 `/api/v1/records` 与 `/api/v1/correct` 幂等同步到指定知识范围：

- 仅对内容哈希发生变化的文档执行修订，未变化自动跳过；本地状态文件缺失时自动按 `sync-doc-key` 标记扫描远端记录并复用修订，避免重复入库。
- 对自由文本评价摘录自动脱敏手机号与邮箱；各门店实际最新业务日期单独标注，不将缺数伪造为零。
- 支持 `--dry-run` 预演与 `--wait-knowledge` 等待当前范围的生效知识提取完成。

示例配置（敏感凭据放独立只读文件，不提交到仓库）：

```bash
node team-app/scripts/sync-business-data.mjs \
  --config /path/to/private/business-sync.json \
  --token-file /path/to/private/sync.token \
  --wait-knowledge
```

其中 `business-sync.json` 支持 `brandName`、`stores`、`warehouseDb`、`forecastDb`、`opsDb`、`kbUrl`、`scopeId`、`stateFile`、`recentDays` 等字段。生产环境建议配合系统定时任务（如 `systemd timer`）在每日业务库一致性热备完成后执行。

### 企微内部群知识查询

在内部测试群中 @ 普通模式机器人提问。机器人调用插件后收到送达回执，群里的「消息推送」显示业务答案及来源。服务对每次查询核对提问者、授权人和全部登记接收人的有效绑定、公司成员身份以及共有的可读范围。

1. 在知识服务的组织管理页核实每位真人群成员的企微 UserID 与知识账号绑定。选择一个已启用的企业微信接入；其公司、品牌或门店上限同样适用。
2. 打开目标群「聊天信息 → 消息推送」，创建专用于这个群的推送并保管好 Webhook。普通模式插件能从已验证的企业域名接收提问者 UserID。它无法核实发起提问的群或自动同步群成员；其他地方触发时，答案仍发往配置的测试群。变更成员前，先暂停插件并核对接收人名单。
3. 在服务端用 `TEAM_WECOM_GROUP_CONFIG_FILE` 指向只有运维和服务账号能读取的绝对路径。以下示例的身份均为合成标识。`members` 的键为企微 UserID，值为知识账号 ID，`grantor_user_id` 必须来自该名单。

```json
{
  "tenant_id": "example-company",
  "app_id": "example-wecom-channel",
  "grantor_user_id": "example-user-a",
  "members": {"employee-a": "example-user-a", "employee-b": "example-user-b"},
  "token_env": "WECOM_GROUP_PLUGIN_TOKEN",
  "webhook_env": "WECOM_GROUP_WEBHOOK"
}
```

4. 服务环境变量 `WECOM_GROUP_WEBHOOK` 保存目标群 Webhook，`WECOM_GROUP_PLUGIN_TOKEN` 保存独立随机凭据（至少 32 个字符）。先备份，再按部署流程加载环境。撤销配置时移除 `TEAM_WECOM_GROUP_CONFIG_FILE` 并重新加载服务。
5. 在普通模式机器人添加 API 插件，插件 URL 填已在企微验证的服务域名，例如 `https://kb.example.test`。授权方式选 `Service token / API key`、位置选 `Header`、参数名填 `Authorization`、值填 `Bearer ` 加专用凭据。提问人请求头 `X-WeCom-User-Id` 由企微生成。工具使用 `POST /api/v1/wecom-group/search`，JSON Body 的必填字符串 `query` 是业务问题，响应字符串 `message` 是送达回执。可使用成员选择测试群内登记的员工。
6. 在插件调试中用无敏感信息的问题确认回执和群内实际投递，再保存、挂载插件并从群里 @ 验收。若推送超时，先核对群内是否已收到；系统会短暂抑制同一员工相同问题的重复推送。

[企微智能机器人插件说明](https://open.work.weixin.qq.com/help2/pc/21652) · [企微群消息推送说明](https://developer.work.weixin.qq.com/document/path/91770)

## 未来内部小程序接入

服务器已实现应用登记、范围上限、员工绑定、官方登录交换与 SDK 请求适配；本次不接入小程序页面。以后每个品牌需要：

1. 正式内部小程序和 AppID，在组织页登记 `channel: miniapp`，选择公司、品牌或门店上限。
2. AppSecret 仅存服务器环境变量；管理页填变量名称 `secret_env`。应用默认停用，未配置凭据不能启用。归属和 AppID 创建后不可更换；未知 AppID 可先留空登记，但获知后要新建接入并绑定员工。
3. 在微信后台配置 HTTPS request 合法域名。页面调用 `wx.login`，只将临时 code 交给知识服务，服务端向微信官方 `jscode2session` 换取 OpenID；页面提交的员工 ID 不作为登录依据。
4. 管理员通过可信的官方身份流程获取并核实“该 AppID 下的 OpenID ↔ 已批准员工”。不同小程序的 OpenID 不自动互认。未绑定者被拒绝，登录接口不向陌生请求返回 OpenID。本版没有自助邀请/认领绑定页面，接入时需补充公司的可信绑定流程，不能让员工自由选择他人账号。
5. 页面提供范围选择、录入/提问模式、来源展开、处理中/失败状态、历史和退出登录，调用共享 SDK。会话默认仅在内存保存，过期重新登录；客户端不得放 AppSecret 或服务器桥接密钥。

```js
import {KnowledgeClient, createMiniappTransport} from './knowledge-client.mjs';

const kb = new KnowledgeClient({
  baseUrl: 'https://kb.example.test',
  transport: createMiniappTransport(wx.request.bind(wx)),
});
// code 来自 wx.login，其余变量由未来页面提供。
await kb.login(applicationId, code);
const profile = await kb.me();
const conversation = await kb.createConversation({scope_id: chosenAuthorizedScopeId});
const response = await kb.sendMessage(conversation.id, {
  text: '一店冷柜已修复，今晚复查', intent: 'save',
  idempotency_key: persistedClientMessageId,
});
```

[SDK](client/knowledge-client.mjs) 无 Node 或微信全局依赖，也能注入其他平台请求。一次发送产生并保存一个消息标识，重试复用，只有新消息才生成新标识。`save/query/auto` 分别是明确录入、提问、自动识别；识别失败或含糊时澄清，不把问题当事实保存。

## 统一 API

### 受信内部小程序身份接入

已有业务后端可申请独立 `agent` 入口，限定公司和品牌，并使用独立桥接凭据。服务器部署前须备份并显式执行 `upgradeFederation(db)`（`src/federation.mjs`）；服务启动不会执行该迁移。未迁移、入口未启用或缺配置时 `/api/v1/channels/:app/federate` 拒绝服务，旧登录入口保持原行为。

命令行迁移仅接受已存在的绝对数据库路径：`node team-app/scripts/upgrade-federation.mjs --db /absolute/private/path/team.sqlite`。该命令没有默认库路径，检查升级前后完整性与外键；先对在线一致备份的隔离副本演练，再停服务备份并升级正式库，不能在线裸拷主SQLite而遗漏WAL。

仅服务器设置 `TEAM_FEDERATION_CONFIG_JSON` 或 `TEAM_FEDERATION_CONFIG_FILE`（两者不能同时提供），配置形状如下，示例均为合成标识：

```json
{"apps":{"synthetic-app":{"company_id":"synthetic-company","tenant_id":"synthetic-tenant","brand_id":"synthetic-brand","operator_user_id":"verified-company-owner","stores":{"hs":"synthetic-store-staff-scope"}}}}
```

每个范围必须是对应有效公司、品牌、具体门店的 `staff` 员工范围；公司公共、管理、负责人范围不能映射为门店。`operator_user_id` 必须是已批准的有效公司负责人，仅作为部署配置授权与审计主体，不作为员工身份或数据作者。应用自己的 `secret_env` 引用独立服务端密钥，不能复用企业微信密钥或将密钥放进客户端。

可信后端验证现有员工会话后，向 `POST /api/v1/channels/:app/federate` 发送 Bearer 应用密钥及 `{subject, company_id, role, store_keys, issued_at, request_id, name?}`。`subject` 为服务端生成的稳定员工标识；`role` 仅允许 owner/staff/clerk，staff/clerk只能一个具体门店；`issued_at` 为Unix秒整数，误差最多60秒；`request_id` 为每次尝试独立生成的8—128字符编号（字母、数字、下划线、连字符），重复声明返回409。请求失败后应使用新声明重新验证业务会话，业务消息自身的幂等编号保持不变。

知识服务为每个 app+subject 创建独立外部知识身份，既有负责人不合并，员工不需要重复注册。此身份不是知识库管理员或公司负责人，不开放密码、设备和普通会话。返回短期 channel token（60秒）；每次重新声明替换当前范围、撤销旧token。业务后端须在每次知识请求前后重验本地员工会话和门店权限，token仅存在服务器内存，不能交给客户端直接访问知识库。业务侧停用/撤权通过当前声明和短期会话收敛，知识服务的手动账号/成员/绑定/联邦身份停用独立生效，重新声明不能复活。

联邦范围是独立上限，即使之后误加 scope grant 或负责人角色，也不能扩大到公司公共、管理范围或旧项目；配置撤销范围立即影响后续知识访问。此机制只接受可信业务服务器，不校验客户端自报角色，不应开放给普通浏览器或未知调用方。正式接入应验证调店、停用、跨店/跨公司拒绝、来源作者和原库保真，自动测试不能替代真实账号验收。

下表均以 `/api/v1/` 开头。普通会话通过 `Authorization: Bearer ...` 传递；浏览器管理使用 HttpOnly、SameSite cookie。应用会话不能使用管理接口或绑定成普通设备会话。所有响应禁缓存，没有跨域通配授权。

| 接口 | 用途 |
| --- | --- |
| `GET capabilities` | 公共能力版本与多模态开关（`multimodal: {ocr, pdf_ocr, asr}`），不含凭据或业务资料 |
| `POST channels/:app/login` | 小程序 `{code}` 登录 |
| `POST channels/:app/bridge` | 可信服务器桥接，独立应用密钥 + 已验签 external_id |
| `GET me` / `POST logout` | 当前员工、授权范围 / 撤销本会话 |
| `POST onboarding/context` | 通过私密邀请读取可申请的品牌、门店和岗位 |
| `GET/POST onboarding/applications` | 本人申请历史 / 提交申请 |
| `DELETE onboarding/applications/:id` | 撤销本人的待审申请 |
| `GET onboarding/review-context` / `GET onboarding/reviews` | 审核人可管理的组织 / 当前有权审核的待审申请 |
| `POST onboarding/reviews/:id` | 核实后批准或拒绝，批准时原子分配岗位 |
| `GET/POST onboarding/invitations` / `DELETE onboarding/invitations/:id` | 查看、创建、撤销自己权限内的邀请 |
| `GET/POST admin/organization` | 公司负责人或平台管理员管理组织 |
| `GET/POST admin/channels` | 管理接入、人工核实绑定、撤销会话 |
| `GET/POST conversations` | 本人当前入口的对话列表 / 创建固定范围对话 |
| `GET/POST conversations/:id/messages` | 读取历史 / 发消息 |
| `GET conversations/:id/requests/:request` | 查询持久请求状态 |
| `POST conversations/:id/delete` | 删除对话、请求及消息，保留已入库来源 |
| `POST search` / `POST state` | 证据检索 / 已确认事项状态 |
| `POST wiki` | 在获准范围内补查 Wiki，返回页面及原文版本 |
| `GET wiki-pages?scope_id=...` | 列出获准范围全部已编译/生效 Wiki 主题页及解析后的原文出处 |
| `GET knowledge-status?scope_id=...` | 查看获准范围的历史回填或生效更新状态 |
| `GET/POST records` | SQL 游标分页读取（支持 `order=asc\|desc`） / 幂等保存 |
| `POST documents/parse` | 解析上传文件（本地解析 `.md`/`.txt`/`.csv`/`.docx`/`.xlsx`/文字版 `.pdf`；配置 OCR/ASR 后支持图片、扫描版 `.pdf` 与音频 `.mp3`/`.wav`/`.m4a`/`.ogg`/`.amr`）并返回预览与分段计划 |
| `POST documents/import` | 将预览后的文件分段或长文本按幂等键写入获准范围 |
| `POST get-records` / `POST extract` | 展开有效来源 / 待确认事项草稿 |
| `POST correct/withdraw/restore/purge` | 作者纠错、撤回、恢复、彻底删除 |
| `GET record-history?id=...` | 当前范围的记录及修订历史 |

单范围用正文 `scope_id` 或 `X-Knowledge-Scope`，GET 还可用查询参数。多范围用 `scope_ids`，最多 40 个、同公司且全部获准后才执行。对话范围和入口不可变，切换范围创建新对话；对话属于个人，同事不能读。目前历史用于展示，本次检索以当前问题为准，尚未实现可靠的“它/刚才那件事”指代解析，提问需写清项目或事项名称。

入职 API 使用普通员工账号会话，允许待审账号提交和查看自己的申请；应用会话不能调用这些接口，避免通过品牌入口扩大管理权限。未来小程序可复用 SDK 中的申请、审核方法，但仍需另做可信的待审员工登录与外部身份绑定流程，不能直接拿未绑定 OpenID 获取内部权限。

消息 `text` 最多 20000 字符，`idempotency_key` 为 1—128 字符，同键不同内容返回 409。升级前旧写入若没有完整回执，也会返回 409 要求先读取确认，不自动重放。响应包含 request_id、status、result、messages；并发重复返回 processing，可轮询或按原标识重试。进程中断后处理租约到期可恢复；核心请求需要调用方重试，微信队列会负责重试。不确定是否写入时先查原请求，不新建标识盲目重发。

对话/消息分页用 limit、before，返回 next_before；记录按录入时间和 ID 用 after，返回 next_after，已删除游标返回 409。检索 `coverage.exhaustive: false` 表示非穷尽，没搜到不能说全库没有；事项覆盖仅限已确认结构化事项。跨店问答提供逐范围覆盖和引用，不能代替完整经营报表。

旧 `/api/*` 和客户端保留，仍执行相同员工及应用范围权限。旧 `/api/ask` 默认 410，新聊天不依赖该兼容开关；旧个人令牌不能登录正式 HTTP。

## 模型、质量和费用

模型按需复用 pi 凭据和注册表，默认 `kimi-coding/k3`，可通过 `TEAM_PROVIDER`、`TEAM_MODEL` 选择单模型，或通过 `TEAM_MODEL_CHAIN="provider1/model1,provider2/model2,deepseek/deepseek-v4-flash"` 配置多模型顺序降级链（前置模型异常、超时或返回空内容时自动切换下一候选）。启动、直接保存、证据读取不要求生成模型可用，自动意图、提取和问答需要模型。失败会明确提示，不能冒充保存或结论。

> 推荐问答使用按量付费的对话模型，例如 `TEAM_PROVIDER=deepseek`、`TEAM_MODEL=deepseek-v4-flash`（凭据用 `DEEPSEEK_API_KEY` 或 pi 凭据）。各家 Coding Plan / Token Plan 订阅套餐的条款通常只允许在编程工具里交互使用，禁止接入自建后端，存在停用风险。

聊天问答采用对话式回答（`src/conversation.mjs`）：模型直接写自然语言，用 `[n]` 标注所用资料，系统把编号映射为引用并从正文中去掉；会带上同一对话最近 6 轮聊天，追问时连同上一句一起检索。自动意图分为 `save`（模型同时生成一句自然确认）、`query`、`chat`（问候、道谢不入库），不会反问“保存还是查询”。回答结果中的 `grounded` 表示是否引用了团队记录。

可选检索配置见 `.env.retrieval.example` 和 [模型对比说明](eval/README.md)：`TEAM_RETRIEVAL_MODE=bm25|vector|hybrid|hybrid-rerank`，`TEAM_EMBEDDING_URL/MODEL/KEY`，`TEAM_RERANK_URL/MODEL/KEY`。

默认全文模式不产生向量费用。向量缓存按范围、端点、模型、文本哈希隔离；当前仍是范围内精确扫描，缺失向量在查询时建立，不是大型 ANN 索引。外部服务会收到本次获准范围的文本，应选择公司允许的数据处理服务。

新聊天最多 80 条证据、总正文 80000 字符、单条 8000 字符；提取最多关联 100 个事项。单次模型等待 60 秒，进程最多 16 个、每员工最多 2 个上游请求。超时结果丢弃，未终止的上游仍占位直到结束。没有跨进程配额或月度费用硬上限。

上线前用真实问题检查：本店查询、跨店汇总、敏感资料、无记录、矛盾状态、晚录入、离职、调店、外部身份重绑及重试。核对丢失/重复、来源正确率、权限拒绝、问题错存、延迟和成本。自动测试与假模型不能替代真实模型验收。

## 更正、删除、保留和备份

正常进展追加新记录，录错才纠错。更正保留 ID、原录入时间和修订快照；原含事项时必须显式提供完整 changes。撤回可恢复，范围内获准成员仍能查修订历史；彻底删除清除正文、修订、事件、全文和无来源事项，清理派生缓存，用哈希墓碑阻止同键重放复活。

保存消息引用原记录，不另复制正文；更正后显示新版本，撤回/删除后不再显示正文。回答在资料或权限版本变化后失效，生命周期操作同步清理活动库内旧派生答案。提问文本保留到个人删除对话；失败/待处理请求可能暂存输入供恢复。收件箱完成/终止时清正文和答复，保留去重元数据。未实现按期限自动清理和批量个人数据导出。

数据库默认 `team-app/.data/team.sqlite`；已有唯一 SQLite 文件沿用，多文件要求 `TEAM_DB`，相对路径以 team-app 为基准。默认项目固定，多旧项目先设 `TEAM_DEFAULT_PROJECT_ID`。升级使用增量建表，不自动合并旧作者。上线前停服务，备份内核库、collector 收件箱及环境配置，并演练恢复；不要在线只拷主 SQLite 文件而遗漏 WAL。

### 网页版知识库工作台

员工在 `/account` 登录后可直接打开 `/kb` 使用网页工作台，所有读写请求与范围展示均实时校验当前员工权限：

- **原始文档**：按授权范围倒序分页浏览已入库文档，支持范围关键词检索、Markdown 渲染阅读、查看修订历史，记录作者可在线更正或撤回。
- **Wiki 整理稿**：通过 `GET /api/v1/wiki-pages?scope_id=...` 列出当前范围已整理的 Wiki 主题页（生效知识模式下自动跟随最新覆盖；后台整理期间显示更新提示并暂退旧稿），点击每条结论后的 `[^短ID]` 脚标即可展开来源摘要或跳转完整原文。
- **塞入新知识（文件 / 图片 / 语音 / 文本）**：支持拖拽或选择 `.md`、`.txt`、`.csv`、`.docx`、`.xlsx`、文字版 `.pdf`（单文件最大 10 MB，服务端本地零外发提取为 Markdown），以及在配置 OCR/ASR 服务后上传 `.png` / `.jpg` / `.jpeg` / `.webp` 图片、无文字层扫描版 `.pdf` 与 `.mp3` / `.wav` / `.m4a` / `.ogg` / `.amr` 音频。所有文件均执行体积上限、声明 MIME 与二进制魔数校验，提取结果在入库前支持员工直接编辑核对，超过单条 20,000 字符上限时按章节自动拆分为多节关联记录幂等写入。生产环境反向代理若需支持最大 10 MB 文件上传，需将 Nginx `client_max_body_size` 调至 `15m` 及以上。

### 多模态提取配置（图片 OCR / 扫描件识别 / 语音转写）

服务通过 `team-app/src/multimodal.mjs` 提供可插拔的多模态提取抽象层，默认关闭；未配置时清晰返回提示（图片/音频返回 `501`，扫描版 PDF 返回 `400`），绝不以占位符冒充已收录。

- **图片 OCR 与扫描版 PDF**（OpenAI 兼容视觉 Chat Completions 接口）：
  - `TEAM_OCR_URL`（必填，如 `https://api.example.test/v1/chat/completions`）、`TEAM_OCR_MODEL`（必填）、`TEAM_OCR_KEY`（按需）
  - 可选：`TEAM_OCR_PROMPT`、`TEAM_OCR_TIMEOUT_MS`（默认 `60000`）、`TEAM_OCR_MAX_BYTES`（上限 10 MB）、`TEAM_OCR_MAX_PDF_PAGES`（默认 `10`）
  - 扫描版 PDF 仅在内嵌文字层为空时触发 OCR，且需要主机安装 `pdftoppm`（`poppler-utils`）将页面转为 PNG；缺少 `pdftoppm` 时返回 `501` 引导用户安装依赖或直接上传截图。
- **语音转写 ASR**（OpenAI Whisper 兼容 `multipart/form-data` 转写接口）：
  - `TEAM_ASR_URL`（必填，如 `https://api.example.test/v1/audio/transcriptions`）、`TEAM_ASR_MODEL`（必填）、`TEAM_ASR_KEY`（按需）
  - 可选：`TEAM_ASR_LANGUAGE`（如 `zh`）、`TEAM_ASR_PROMPT`、`TEAM_ASR_TIMEOUT_MS`（默认 `90000`）、`TEAM_ASR_MAX_BYTES`（上限 10 MB）
- **对话消息附件**：`POST /api/v1/conversations/:id/messages` 支持可选 `media: {filename, content_base64, mime_type?}` 字段，转写/识别完成后走统一入库与问答流程，数据库仅保存哈希元数据，不落盘原始 base64。
- **企业微信采集联动**：采集端默认拒收图片与未转写语音；当知识内核已配置 OCR/ASR 且采集端显式设置 `COLLECTOR_ENABLE_OCR=1` / `COLLECTOR_ENABLE_ASR=1`（或 `COLLECTOR_ENABLE_MULTIMODAL=1`）时，采集工作进程会通过 `media/get` 下载附件并调用 `/api/v1/documents/parse` 转写后走统一对话入库，任务完成后清除队列中的附件元数据。
- **安全边界**：`TEAM_OCR_URL` / `TEAM_ASR_URL` 仅接受 `http/https` 且禁止内嵌账号密码；出站请求禁用重定向；上游异常响应体与密钥绝不回显给前端或写入日志。

### Wiki 补查

聊天先匹配原始记录。对于缺少全部或部分证据的问题，有匹配且来源版本有效的整理稿时再补查 Wiki。电脑 Agent 可用 `node team-app/scripts/knowledge.mjs wiki --query '入职流程'`，指定单范围时加 `--scope ID`。整理稿用于定位和补充原文，引用它时附带对应的原文记录。

Wiki 存放在知识服务的私有绝对目录 `TEAM_WIKI_DIR`。生效知识模式下，服务在更新完成后按对象自动生成 Wiki，页面引用给出对应的原文版本。整理期间旧页面退出查询。手动重建可用 `node kb-system/librarian/scripts/compile.mjs`，为脚本配置相同目录、`KB_URL`、授权身份的 `KB_SERVICE_TOKEN` 与 `KB_SERVICE_SCOPE`。

旧模式继续通过该脚本或外部调度器编译，需要额外配置 `KB_LLM_*`。一次编译一个授权范围，源记录变化后旧快照退出查询，重新编译后替换旧稿。单范围来源超过编译输入上限会报告失败。Wiki 目录只交给服务和编译进程，避免静态发布。

旧平面 Wiki/静态摘要默认停用，即使开启 `KB_ENABLE_LEGACY_EXPORT=1` 也拒绝公司权限范围。旧导出文件需单独管理，不能发布；计数游标、增量覆盖和删除依赖尚未重构，不能当受控公司事实来源。

彻底删除只清除活动服务内容，不能追回已经发到微信的消息、下载副本、外部模型缓存、备份或文件系统历史。权限撤销同样不能追回已发送内容。备份要限制访问并设公司认可的保留期限。

### 生效知识与旧库回填

启用生效知识模式后，同一知识范围、同一对象、同一字段和适用条件内，最后成功存入的有效记录生效。经原文复核为同义的字段会归并。更正按新一次提交计，恢复沿用原有顺序，撤回或彻底删除最新版时回到最近一条仍有效的记录。比如一条记录同时写了周六 9:00 开门、18:00 关门，下一条只改为 10:00 开门，18:00 关门仍有效。来源和历史可用 `get`、`records`、`history`、`timeline` 查看。

保存事务同时登记后台任务。模型提取有原文支持的事实和值，数据库按提交顺序选择生效值。常规事实和明确的日期例外可以同时保留，`search` 接受 `as_of: "YYYY-MM-DD"`，电脑端可加 `--as-of YYYY-MM-DD`。已有向量和重排配置可以继续用于生效事实。整理未完成时，检索通过 `coverage.status: "updating"` 报告对应范围在更新，聊天也会提示；原文可照常读取。已登记事项、微信对话和电脑端检索共用同一套生效数据。旧服务端 `/api/ask` 在生效知识模式下停用，问答走统一对话 API。

已有库先备份，再用 `TEAM_CURRENT_KNOWLEDGE=backfill` 启动，使用现有 `TEAM_MODEL_CHAIN` 或 pi 模型配置后台回填，查询保持旧模式。通过员工会话按授权范围查询 `GET /api/v1/knowledge-status?scope_id=...`，`updating: false` 表示该范围已处理完当前记录。回填请求中的资料会发送给服务配置的生成模型。回填和真实样本验收完成后，以 `TEAM_CURRENT_KNOWLEDGE=1` 重启启用新读法，并在需要 Wiki 时设置 `TEAM_WIKI_DIR`。新建环境可直接使用 `1`。停用开关可恢复旧读法。

模型提取后还会独立复核对象、字段、条件和数值是否在原文中对应。升级时已提取的旧候选会自动排队复核。回填后用代表性资料核对常用别名、门店、日期和更正结果。`rejected_facts` 报告已处理记录中未获采用的候选数，原文仍可读取。提取或复核失败会后台重试，有待处理记录的范围会持续显示更新中。

## 后续顺序

1. **真实试点**：先两家门店，再逐步扩到 12 家。核对身份、权限、模型质量和恢复流程，不将旧库未经审核全部导入。
2. **内部小程序**：完善可信员工绑定和聊天页面，复用 SDK，各品牌登记入口，不复制知识内核。
3. **知识整理能力**：附件对象存储、病毒检查、OCR、语音转写、文件版本、正式制度审批和分层摘要。
4. **经营分析**：接入收银、库存、排班、财务系统并统一口径。聊天记录不适合精确计算营业额，统计应走受权限控制的结构化查询。
5. **规模化**：索引变慢、写入竞争或多公司需独立部署时，再迁移 PostgreSQL + 行级隔离、后台索引、对象存储、分公司配额、审计导出和监控。按实测容量决定服务器规格。

运行 `npm test` 或 `npm run quality-and-tests`，覆盖内核、SDK、真实本机 HTTP、队列和导出权限；CI 使用 Linux/Windows。实际微信收发、电脑登录和模型生成仍需目标环境验收。当前试点使用固定版本发布，旧的 main 轮询更新已停用；其他环境若配置了自动部署，合并前仍须核对部署行为、配置和备份。
