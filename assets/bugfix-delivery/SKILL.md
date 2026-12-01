---
name: bugfix-delivery
version: 1.0.0
description: "缺陷交付闭环：修 bug 开始时提醒改 JIRA 状态，修完后生成 commit message 并提交（仅 salesorder_front 下与本 bug 相关的文件）、完成发版登记（不做表内查重）、再提醒将 JIRA 改为 Under Deployment 并给出评论素材（根因/解决方案/影响范围）。当用户说 /bug-start、/bug-ship、修完了提交并发版登记、开始修这个 bug、提测登记时使用。"
metadata:
  requires:
    bins: ["git", "lark-cli"]
  config: "./config.json"
---

# bugfix-delivery — 缺陷交付闭环

两条命令、一个主键（JIRA 单号）、一份状态文件。**JIRA 只提醒不接入**，不调用任何 JIRA 接口。

| 命令 | 时机 | 动作 |
| --- | --- | --- |
| `/bug-start [单号]` | 开始修 | 建状态文件 + 提醒改 `In Progress` |
| `/bug-ship [单号]` | 修完 | 预检 → 暂存筛选 → commit → 发版登记 → JIRA 提醒 → 回执 |
| `/bug-ship resume` | 中断后 | 读状态文件，跳过已完成步骤 |

## 0. 铁律

1. **commit 是硬门禁**：本次未产生提交，后续登记与提醒一律不执行。
2. 只暂存 `salesorder_front/` 下**与本 bug 相关**的文件；其余文件不暂存不提交。
3. 不调用 JIRA 任何接口；不自动 push、不建 MR、不自动关单。
4. 不做表内查重，幂等只依赖状态文件。
5. 任一确认点选 N → 立即终止，无外部写入。

## 1. 配置

### 1.1 本技能配置（可选）

`.trae/skills/bugfix-delivery/config.json`，缺失时使用下列默认值，无需创建：

```json
{
  "remind": {
    "inProgress": "In Progress",
    "underDeployment": "Under Deployment",
    "commentTemplate": "根因：{rootCause}\\n解决方案：{solution}\\n影响范围：{impactScope}"
  },
  "git": {
    "pushAfterCommit": false,
    "stageScope": "salesorder_front/",
    "stagePolicy": "bug-related",
    "typeMap": {
      "feature_BUG_": "fix",
      "feature_BR_": "ask",
      "feature_PERF_": "perf",
      "hotfix_": "fix"
    }
  }
}
```

- `stagePolicy`：`bug-related`（默认，按相关性筛选）/ `scope-only`（仅按目录筛选）
- `typeMap` 值为 `ask` 时，在提交门禁中询问 `fix` / `feat`

### 1.2 发版登记配置（必读，复用 release-register）

统一读取 `.trae/skills/release-register/config.json`，本技能不重复维护 token 与表 ID。

启动校验，命中任一条件即中止并提示补全：

| 校验 | 处理 |
| --- | --- |
| 文件不存在 | 提示按 `config.example.json` 创建后重试 |
| `baseUrl` 含 `xxx` 等占位符 | 提示替换为真实多维表链接 |
| `baseToken` / `tableId` / `viewId` / `openId` 为空 | 逐项提示补全 |
| `mergeOwner.id` 为空 | 询问一次「代码合并负责人的 open_id」，拿到后回写 `config.json` |

## 2. 状态文件

路径 `.trae/.delivery/<jiraKey>.json`（已被 `.gitignore` 忽略，禁止提交）。

```json
{
  "jiraKey": "RUBYCF-50293",
  "jiraKeySource": "branch",
  "repo": "crm-front-handling",
  "branch": "feature_BUG_50293",
  "startedAt": "2026-11-27T09:32:00+08:00",
  "commitMessage": "fix(50293): 修复orderLineInfo的serialNumber",
  "mode": "remind",
  "steps": {
    "jiraInProgress": { "status": "pending" },
    "commit": { "status": "pending" },
    "releaseRegister": { "status": "pending" },
    "jiraDeployment": { "status": "pending" }
  }
}
```

- `steps.status`：`pending` / `done` / `confirmed` / `skipped` / `failed`
- `commit` 额外记 `hash`；`releaseRegister` 额外记 `recordId`、`recordUrl`
- 每完成一步**立即写盘**，不要攒到最后

## 3. 单号解析

优先级（命中即止）：

1. 命令参数：`/bug-ship RUBYCF-50293`
2. 分支名：`feature_BUG_50293` / `feature_BR_50293` / `feature_PERF_50293` → `RUBYCF-50293`
3. 最近 20 条 commit msg 中提取 4 位以上数字
4. 都没有 → **询问用户，禁止猜测**

**人工覆盖**：解析结果只是默认值，任何环节都可改。

| 场景 | 处理 |
| --- | --- |
| 参数与解析不一致 | 以参数为准，预览标注「已覆盖（原解析：xxx）」 |
| 确认环节修改 | 以修改值为准，后续 commit / 登记 / 状态文件 / 提醒全部使用新单号 |
| 状态文件命名 | 以最终单号命名；已存在则复用，不新建 |
| 来源留痕 | `jiraKeySource`：`arg` / `branch` / `commit` / `manual` |

> 分支前缀只用于推断默认值，**不代表任务类型**。非生产环境 bug 允许在 `feature_BR_` 分支修复，此时单号仍是该 BR 单号，但 type 与登记任务类型都应为 `bug`。

特殊分支：

| 分支 | 处理 |
| --- | --- |
| `hotfix_YYYYMMDD` | 无单号，强制询问一次，结果写入状态文件 |
| `master` / `sit` / `uat` | 拒绝执行，提示切特性分支（**先于单号解析判断**） |

## 4. `/bug-start`

1. 分支校验 → 解析单号（可覆盖）→ 读取已有状态文件（有则复用，不覆盖 `done`/`confirmed`）
2. `jiraInProgress` 已为 `confirmed` → 提示已提醒过，结束
3. 打印提醒卡片，询问是否已改为 `In Progress`
4. `Y` → 记 `confirmed` + 时间；`N` → 保持 `pending`，不阻断
5. 输出状态文件路径

```
────────────────────────────────────
  JIRA 待办提醒
  工单：RUBYCF-50293
  操作：状态改为 In Progress
────────────────────────────────────
  已手动修改完成？(Y/N)
```

## 5. `/bug-ship`

### Step 1 预检

```bash
git rev-parse --show-toplevel
git branch --show-current
git status --porcelain
git diff --stat
date '+%Y-%m-%d %H:%M'
```

- 分支为 `master`/`sit`/`uat` → 中止（先于单号解析）
- 解析单号并展示，允许覆盖
- 变更涉及 `salesorder_front/` 时执行 `cd salesorder_front && npm run lint`；**只报告**，失败时询问「继续 / 先修」；`--skip-lint` 可跳过

### Step 2 暂存筛选（三张清单）

变更按下列顺序归类：

| 清单 | 判定 |
| --- | --- |
| 已排除（路径不符/敏感） | 路径不在 `stageScope` 内，或文件名是 `.env` / `config.json` |
| 待提交（相关） | 路径合规，且属于本次会话为修该 bug 修改/新建的文件，或 diff 与 bug 现象、根因直接相关 |
| 待确认（相关存疑） | 路径合规但无法判定相关性 |

规则：

- 明确排除：调试日志 / 临时 mock、纯格式化、顺手改的无关文件
- **待确认项默认不暂存**，由用户逐个勾选
- 无待提交内容 → 提示「未识别到与本 bug 相关的变更」并**终止本次流程**，不询问"是否全部加入"，禁止静默 `git add -A`

### Step 3 commit

message 规则：`{type}({单号数字}): {中文摘要}`

- `type`：按 `git.typeMap` 的分支前缀取值；`ask` 时在门禁中询问 `fix` / `feat`；支持 `--type` 覆盖
- 摘要：由变更文件主模块生成，展示给用户并可修改
- 上限 72 字符

门禁（展示后确认）：

1. `git diff --stat` + 最终 message + **待提交清单** + **已排除清单** + **待确认清单**
2. 确认后逐项 `git add <文件>`，再 `git commit -m "<message>"`
3. `pushAfterCommit` 为 `true` 时需二次确认后 `git push origin <branch>`；默认不 push
4. commit 成功 → 状态文件记 `done` + `hash`

**未产生提交 → 终止，不执行 Step 4/5。**

### Step 4 发版登记

字段推导沿用 release-register，差异点：

| 项 | 规则 |
| --- | --- |
| 备注说明 | 取 Step 3 的 commit message |
| 归属环境 | **写入小写** `sit` / `uat` / `prod`（大写会报 800030005） |
| 代码合并负责人 | 人员字段：`[{"id":"<mergeOwner.id>","name":"<mergeOwner.name>"}]` |
| 修复开发人员 | `[{"id":"<openId>"}]` |
| 任务类型 | `feature_BUG_` → `bug`；`feature_PERF_` → `自行优化`；`feature_BR_` 询问「是否需求衍生 bug」→ Y 为 `bug`、N 为 `需求` |
| 发版批次 | 当前时间 `<12:00` → `11:00`，否则 `17:00`；`紧急` 仅由用户指定 |
| 查重 | **不做**；状态文件 `releaseRegister` 已为 `done` 时跳过 |

**必须展示 12 字段预览并经确认后写入。** 未映射仓库直接中断。

Windows 写入方式（禁止内联 JSON）：

```powershell
$json = '{"records":[{"fields":{...}}]}'
Set-Content -Path "$env:TEMP\bugfix-delivery.json" -Value $json -Encoding utf8
lark-cli base +record-batch-create --as user --base-token <baseToken> --table-id <tableId> --json "@$env:TEMP\bugfix-delivery.json"
Remove-Item "$env:TEMP\bugfix-delivery.json"
```

提取 `record_id`，链接 `{baseUrl}&record=<record_id>`，写入状态文件。

### Step 5 JIRA 提醒

```
────────────────────────────────────
  JIRA 待办提醒
  工单：RUBYCF-50293
  操作：状态改为 Under Deployment
────────────────────────────────────
  评论素材（可直接粘贴）：
  根因：xxx
  解决方案：xxx
  影响范围：xxx
────────────────────────────────────
  已手动修改完成？(Y/N)
```

- 评论素材**只有三项**：根因 / 解决方案 / 影响范围；不含 commit hash、飞书链接、批次等其它内容；号码等敏感信息打码
- 素材先由 diff 预填草稿，展示给用户确认或改写后再输出
- 卡片**不含任何链接**
- `Y` → `jiraDeployment` 记 `confirmed`；`N` → 记 `pending`，提示可用 resume 再提醒
- 不阻断：commit 与登记结果均已生效

### Step 6 回执

输出：单号、commit hash、发版登记 record 链接、两步 JIRA 状态（已确认 / 待确认）、状态文件路径。

## 6. `/bug-ship resume`

读取状态文件，只补跑 `pending` / `failed` 步骤：

- `commit.status = done` 且含 hash → 跳过提交，从登记继续
- `commit` 为 `pending` / `skipped` → **仍终止于 commit 门禁**，提示先完成提交
- `releaseRegister` 为 `done` → 跳过登记
- `jiraDeployment` 为 `pending` → 补提醒

## 7. 幂等矩阵

| 步骤 | 判定 | 重复执行 |
| --- | --- | --- |
| jiraInProgress / jiraDeployment | 状态文件为 `confirmed` | 不再提醒 |
| commit | 状态文件为 `done` 且含 hash | 跳过 |
| commit 未发生 | 无相关变更 / 用户取消 | 终止，登记与提醒不执行 |
| releaseRegister | 状态文件为 `done` | 跳过（不做表内查重） |

## 8. 失败处理

| 场景 | 处理 |
| --- | --- |
| 配置缺失或含占位符 | 中止并逐项提示补全，不写入 |
| 归属环境非法 | 拒绝，要求重输，不写入 |
| 仓库未在映射表 | 中断并告警，不进入预览 |
| 飞书字段校验失败 | 回到预览修正后重试，**不重复创建** |
| 飞书权限不足 | 原样输出错误与开通指引，不伪造成功 |
| 网络超时 | 状态文件记 `failed`，提示 `resume` |
| lint 失败 | 报告后由用户决定，不自动修改 |
| 用户任一确认点选 N | 立即终止，无外部写入 |

## 9. 禁止事项

1. 不调用 JIRA 接口（读写都不做）
2. 不自动 `git push`、不创建 MR、不合并、不关单
3. 不静默 `git add -A`；不提交 `config.json` / `.env`
4. 不清除状态文件；`.trae/.delivery/` 不入库
5. 不在待确认文件未经勾选的情况下暂存
