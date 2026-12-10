# V3 core 平台资格验证与 runtime 路线更正（2026-11-12）

> 执行后补记：本页原申请已获批并执行到创建工具失败，按规则 STOPPED；仅一个 ZIP 对象上传成功，新函数/Timer/函数调用均为 0。下文封存时“待批准/零写入”描述属于历史申请状态。当前只读诊断和补充方案见[创建通道补充申请](V368_CORE_PLATFORM_CREATE_REAPPLICATION_20261112.md)，未再次提交创建。

## 先更正生产路线

[CloudBase UpdateFunctionConfiguration 官方接口](https://cloud.tencent.com/document/api/876/137946)（页面更新于 2026-11-10）明确说明 Runtime：“创建时指定，目前不支持修改”。[SCF 对应接口](https://cloud.tencent.com/document/product/583/18580)也给出相同限制。SDK 的公共 ICloudFunction 类型虽然含 runtime 字段，不能据此推断已有函数可以修改它。

撤回“七个现有 Node16 函数直接改 runtime 为 Node24”的执行路线。旧机器申请保留为不可执行的事实清单，P9 阻塞，`deployment_ready:false`；任何静态 PASS 都不代表允许部署。P8 物理名/签名身份绑定的本地修复仍保留，可供另行设计的同名迁移使用，但不证明平台能修改 runtime。

生产迁移需重新比较新名称并行切换与受控同名重建，明确调用方、Timer、入口网关、环境值供应、旧实例静默期和回滚；七个零新建更新申请不能自动扩大为删除/重建或新增七个函数。当前不选择或执行生产破坏性操作，Gen-1/Gen-2 和旧探针保持。

## 本次准备的隔离探针

源码目录 `probes/v3-core-platform/`，仅新建 `writerCorePlatformProbe20261112`（Nodejs24.11、10 秒、预期 256 MB）和一次性 Timer `corePlatformOnce20261112`，不尝试 Node16→24 更新。

探针只读取运行时公开元数据、固定函数名/环境匹配、`TRIGGER_SRC` 和四字段 Timer 形状。调用 SDK `getCloudbaseContext()` 时不传 event；不 init SDK、不访问数据库、不发子调用、不导入生产业务、不生成或读取签名密钥。日志只记录白名单元数据，不输出完整 event、headers、SDK context、process.env 或异常消息。

拟申请的固定顺序：

1. 新鲜只读预检，确认原环境、函数/Timer 不存在；封包哈希、干净源码及 SDK 依赖哈希一致。若同名存在就停，不覆盖、不换名。
2. 获取平台新 `fnzip-upload/...` 对象的一次上传地址，将精确 ZIP 上传一次；不创建桶、不覆盖已有对象、不自行清理。
3. 通过 code 三元组创建唯一新函数，`force:false`、`autoGrant:false`，不云安装依赖。读回 runtime、状态、预算、无 Timer/环境值和代码摘要。任何差异就停，不用更新代码补救。
4. 仅新函数配置一次异步 TTL600、运行错误重试 0，读回后才继续。系统/432 错误仍可能重试到 TTL；三次名义调用不是平台总次数硬上限。
5. 由封存算法 `oneOff` 在准备后 180 至不足 240 秒内安排一个 occurrence。仅新函数配置一次公开的 `CORE_PLATFORM_SCHEDULED_FOR` 时间值，不提交 runtime 字段；不修改任何生产环境变量。
6. SDK 伪造同一四字段 Timer 调用一次，要求 Node24、正确环境/函数及 `REJECTED_NON_TIMER`。距离发生至少 60 秒才创建唯一一次 Timer；过期就停，不重新排期。
7. 只读观察首个真实 Timer 的日志，要求真实来源 timer、空 Message、固定名称及时间、四字段（仅容忍既有空 tcbContext/userInfo）。首个不合格结果立即停止。
8. 合格原生记录出现后，SDK 再伪造同一事件一次。要求拒绝，且 runtime_instance 与原生调用相同；若落到冷实例则 warm 来源隔离证据不合格，不补调。

成功只证明新函数 Node24 与当前 Timer/来源契约，不证明 runtime 可修改、不证明生产原位入口、长任务传输或业务去重已经在云端合格。

## 范围与停止

名义 SDK 调用 2 次、自然 Timer 1 次；不主动抛错，不做失败重试实验。数据库文档与业务执行均为 0。系统重试观察到终态或 TTL；不重提、不重置、不换名、不删函数/Timer/上传对象。异常仅允许对本次新 Timer 最多一次 CLOSE，应急停用不等于已排队事件取消。

所有创建、上传、配置、调用和应急 CLOSE 都要在完整源码 SHA、ZIP/map 和申请 SHA 封存后单独批准。本次生成申请不执行这些云端写操作，旧批准不适用。

## 已封存的待批版本

- 源码：`eff3bf68632b89e22fc0f289758ca54e8b5dec04`。
- ZIP：`c8890a73682116556fa28a63dbf9c1d5f67ffa0c067302bc47ed32dd004cc017`，3,530,407 字节、1,709 文件，其中 1,703 个 SDK 依赖逐字节保留。
- 完整申请：仓外 `core-platform-probe-eff3bf6-20261112/APPLICATION.json`，SHA256 `3d64c494fc03192f044d1fe2938d4da1d88411180fe0b05d998606733a0afcd0`；定位收据 `release/runtime24-core-platform-probe-candidate.json`。
- 验证：Stage A 126/126，Stage E、冻结门禁、Node24/22 模型通过；实际封包入口回放通过，但 SDK 元数据和 runtime 是模拟，平台证据仍为 NOT_PROVEN。
- 只读预检：原环境 22 函数，新探针不存在，七个 Core 仍为 Active/Node16。执行前必须再查一次；若状态变化就停，不覆盖。

本申请只覆盖上述新隔离探针、一个一次性 Timer、一个平台分配的专用代码上传对象，以及新函数的两次配置和两次 SDK 调用。当前云端写入/调用均为零，待用户精确批准。生产 runtime 迁移不在该批准内。
