# V3 core 隔离探针创建通道补充申请（2026-11-12）

## 原批准执行结果

原申请 SHA256 `3d64c494fc03192f044d1fe2938d4da1d88411180fe0b05d998606733a0afcd0` 已经执行并停止，不再是“尚未执行”。

一次 ZIP 上传成功（HTTP 200）；随后 `manageFunctions(createFunction)` 返回 `success:false`，消息为“不支持的运行时环境 Nodejs24.11”，工具报告 CloudBase MCP v2.37.6。它列出的运行时最高 Node22。原本机 CLI 3.8.5 的运行时选项包含 Node24.11；本环境也有既有 Active/Node24.11 探针。尚未据此证明新建接口在本环境可接受 Node24，不能把工具错误解释为平台整体不支持它。

失败后的完整函数清单仍为 22 个，新探针不存在；既有函数的名称、ID、namespace、runtime、状态和修改时间与调用前一致。没有新 Timer、配置写、函数调用、运行时更新或清理。唯一已确认云写为一个代码对象上传。原 `EXECUTION_STATE.json` 保持 STOPPED，上传和创建步骤已消耗。

## 本地修正与新申请边界

[CloudBase 原生 CreateFunction](https://cloud.tencent.com/document/api/876/137951) 明确声明 `tcb`、版本 `2018-06-08`、`EnvId/FunctionName/Runtime/Code` 等参数；[CodeReq](https://cloud.tencent.com/document/product/876/34822) 说明 COS 桶名不带 appid，路径以 `/` 开头。新纯函数 `probes/v3-core-platform/reapply.js` 生成这个请求，不直接执行网络操作。

新申请只改变**创建通道**：拟用 `callCloudApi(service=tcb, action=CreateFunction)` 单次创建仍不存在的 `writerCorePlatformProbe20261112`，显式 Nodejs24.11、10 秒、256 MB、禁止在线安装依赖。不升级/修改全局 CLI、MCP 或 SDK，不降级 Node22，不换函数名，不修改既有函数。

复用原 ZIP：`c8890a73682116556fa28a63dbf9c1d5f67ffa0c067302bc47ed32dd004cc017`（封包源码 `eff3bf68632b89e22fc0f289758ca54e8b5dec04`）。**不重新封包或上传**。原 COS 对象只读 info 查询成功，ETag 为 `df1852b291e7c938824ad83e51541907`，等于本地 ZIP MD5。执行前再核验；缺失或不符就停，不自动补上传。

创建请求复用原环境已有 `TCB_QcsRole` 和既有 CLS logset/topic，只把绑定写入**新函数**。这些字段来自 `writerEntryWorker24` 的只读元数据，不更新该旧探针。显式禁止自动创建 CLS topic 或索引，不调用 CAM，不修改 IAM/CLS 资源或权限。创建后必须同时检查请求 ID、嵌套 `SCFErrorCode/SCFErrorMsg`、Active 状态、预算、代码 SHA、空环境及绑定；成功外壳不能遮住嵌套错误。

其余尚未执行步骤保持原方案：仅新函数各一次 TTL600/运行错误重试0、公开触发时刻配置；一个准备后 180 至不足 240 秒发生的一次性 Timer（创建时至少剩 60 秒）；两次 SDK 伪造 Timer 加一次自然发生。系统/432 仍可能重试到 TTL，名义三次不是平台总次数上限；不主动失败、无业务/数据库访问。后置 SDK 若冷实例则 warm 来源隔离不合格，不补调。

新执行用独立账本，旧 STOPPED 账本和原批准不重置、不续跑。新批准最多增加一次创建提交；未知响应也消耗额度。异常停止，不重提、不重排、不换接口、不清理；只有本次新 Timer 可最多一次 CLOSE。原上传对象继续保留，不删除。

## 当前状态与批准要求

截至本文件生成，只做了本地代码和只读诊断，未提交新 CreateFunction。生产、旧探针与 Gen-1/Gen-2 未改；生产 runtime 直接更新仍受 P9 阻塞。

原批准明定异常后停止，禁止重提。因此改通道后的第二次创建提交需要新的完整申请 SHA 及控制代码完整源码 SHA 单独批准，不能把“继续”解释为解除旧申请的次数限制。新控制代码与原封包源码分别绑定；封包的 SOURCE_IDENTITY 仍保持 eff3bf6，不能伪造为新控制代码提交。

## 已封存的补充申请

控制源码 `95aea86be734a5d87bd865b8c09132f917937d0f`；封包源码仍为 `eff3bf68632b89e22fc0f289758ca54e8b5dec04`，ZIP 不变。完整申请位于仓外 `core-platform-reapplication-95aea86-20261112/APPLICATION.json`，SHA256 `b2f383fa5628c832c876c4bf4a9ff0dca82139eadc82ee7d39e412e818f2fded`；定位收据为 `release/runtime24-core-platform-probe-reapplication-20261112.json`。

Stage A 127/127、Stage E、Node24/22 新请求模型与离线申请校验通过。原停止账本的字节哈希绑定在新申请中；后续使用独立账本。新通道尚未云端执行，平台资格仍未证明。
