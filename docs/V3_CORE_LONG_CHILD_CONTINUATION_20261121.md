# V3 Core 隔离长调用续办申请（2026-11-21）

## 当前事实

用户批准补充申请 `752ec53ba34c5f3ae1bb5befd1c92d3e4d578d964f5da5882cf2896ad99d4057` 后，已成功 PUT 同一 ZIP 一次，并通过原生 tcb/CreateFunction 创建父探针 `writerCoreBudgetProbe20261121`。随后本机校验器只接受带 Response/data 包装的响应，没有接受 MCP 直接返回的原生 RequestId，导致创建步骤被本机判为 FAILED_OR_UNKNOWN，账本转入 STOPPED。

这是执行适配器处理不完整，不是平台拒绝，也不是自动审批拒绝。没有重新提交创建，没有继续配置或创建 Timer。两个旧停止账本都保留，不改写其失败记录。

独立只读复核：父探针 `lam-jd0r2nc1` 为 Active / Nodejs24.11 / 120秒 / 256MB；云端返回的 CodeSha256 与已批准 ZIP 完全相同。执行角色与 CLS 沿用批准值，InitTimeout65秒，环境变量为空，Timer为空。当前32函数，原31函数的名称、ID、命名空间、运行时、状态、修改时间逐项一致。子探针仍不存在。本轮没有提交函数调用，没有数据库/业务操作，没有生产或Gen修改。停止收据见 `release/v3-core-long-child-parent-stopped-20261121.json`。

## 本机修复与验证

- 创建响应校验同时接受实际 MCP 原生对象及 Response/data 包装；所有包装层的 success:false / Error / SCFErrorCode / SCFErrorMsg 均会拒绝。缺 RequestId、类型错误或响应不明仍停止。
- 无环境变量时，平台的 Variables:null 与空数组都视为空；缺字段、非数组对象或实际变量不会被视为空。
- 新续办合同只有六个写步骤，不存在 code_upload / create_parent 步骤。新账本不会冒充旧创建成功，也不重置旧账本。
- 新桥绑定续办合同、请求校验器、账本、桥和排程器的实际文件 SHA。子函数创建前必须重新只读核验32函数及父探针代码；预检超过5分钟、资源漂移或子名称占用均在 INTENT 前拒绝。
- 用本次真实成功响应做六步完整桥接回放；覆盖旧账本不能恢复、对象/函数身份漂移、顺序、失败停止和单次应急关闭。全部为本地内存响应，无网络或云调用。

## 新申请仅包含的六步

复用现有父探针与已上传对象 `fnzip-upload/1795264551-0b5511b44c274209/writerCoreBudgetProbe20261121.zip`。不申请新上传地址，不 PUT，不创建或更新父探针代码。

1. 仅一次原生 tcb/CreateFunction 创建 `writerCoreBudgetWorker20261121`，Node24 / 30秒 / 256MB，使用同一 ZIP，禁止在线安装依赖，复用既有执行角色和 CLS。
2. 父探针仅一次配置 TTL600 / 运行错误重试0。
3. 子探针仅一次配置同样的 TTL600 / 运行错误重试0。
4. 父探针仅一次配置公共 CORE_BUDGET_SCHEDULED_FOR。
5. 子探针仅一次配置同一公共时刻。
6. 仅新建一次父 Timer `coreBudgetOnce20261121`。

父等待55秒，再唯一 SDK 调用等待19秒的子探针，验证剩余执行预算确实传给 SDK。两个函数及异步配置读回通过后，只准备一次，安排准备后180至不足240秒发生，创建 Timer 时至少剩60秒。名义2次平台调用不是硬上限；432/系统错误仍可能重试至 TTL600。触发后900秒才对两函数进行完整分页日志普查。

异常停止，不重提、不换接口、不重排、不覆盖、不更新代码、不删除或清理。仅本次新 Timer 在尝试创建后允许最多一次 CLOSE；CLOSE 不取消已排队或执行中的请求，仍须观察。无人工探针调用，不主动失败。

不改生产、旧探针、Gen-1/Gen-2、IAM、CLS或密钥；仅本次已建父探针允许上述两项配置。本申请不包含生产升级、业务调用、HOLD恢复或历史 UNKNOWN 重放。

## 授权边界

原批准明示“异常停止，不重提”，因此本轮不能靠旧授权自动续跑。续办改变了控制源码，并复用已创建资源，须对新的完整源码 SHA 和完整申请单独批准。封存前不执行任何后续云写；封存引用将由独立元数据提交补齐。

## 本轮门禁与执行注意

最终 Stage A 138/138；Stage E密钥扫描通过；不可变锁23/23、Gen-1特征锁11/11通过。三个受影响探针/控制测试在Node22和Node24均通过，实际TTY的CR输入与不回显实测通过。业务目录 src / cloudfunctions / ml 没有改动。

门禁命令使用 `node scripts/test-all.js --stage=A`，必须带等号。曾因误用空格参数同时启动两套全门禁，固定临时文件发生竞争，已停止误启动进程；随后单独按正确参数运行138/138通过。未修改业务或Gen代码来迁就测试。

MCP callCloudApi的异步配置读回同样是原生对象；进入既有 `requests.verifyAsync` 时显式使用 `{data: nativeResponse}` 包装。已用只读得到的原生结构离线回放预期TTL/重试设置。父函数当前仍是平台默认TTL21600/运行重试2，尚未配置；无Timer且未提交调用。本次续办必须先完成两函数TTL600/运行重试0并独立读回，才允许排程。

## 精确封存引用

- 控制源码：`59a9c64172eb5f4c4ee4cc67ef90ebebc872bf22`。
- 载荷源码保持：`50fcd0f88d120bdf044b7994cf6c87a1596833ab`。
- ZIP SHA256保持：`6ae6099096a6d35760b31a88c6044dbf8d0a820a45200340f79dde4bbc43f5cb`。
- 完整续办申请 SHA256：`79f272278ffabc718bb3c69c7cbacabe09633c28554fbabd2c6c926f653d7b91`。
- 申请路径：仓外审计目录 `budget-continuation-59a9c64-20261121/APPLICATION.json`。
- 收据：`release/v3-core-long-child-continuation-20261121.json`。
- 本新申请尚无授权文件、执行账本或任何云端写。两个旧停止账本不重开，旧生产状态未恢复。
