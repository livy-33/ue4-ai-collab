---
trigger: model_decision
description: UE4 Mac 宿主与 iOS（真机 arm64 / Apple Silicon 模拟器）项目外隔离构建、签名与重签、Metal/Cook 边界、真机日志与已知系统陷阱规范
---

# Mac 宿主与 iOS 构建协作规范（UE {{UE_VERSION}}）

明确或延续 iOS 任务时优先适用本规则。Windows 引擎目录不包含完整的 Mac Editor、Metal 工具链与宿主依赖，**不可直接拷贝 Windows 引擎目录到 Mac 上运行**。

---

## 1. 项目外隔离构建目录（Out-of-Tree Build）

为避免 Mac/iOS 专用的临时补丁、转换后的静态库、模拟器 Shader 或生成的 `Build.cs` 污染共享 Git 工作区，强烈建议在项目外建立同卷（如 APFS）无空格构建根目录（例如 `export UE_IOS_WORK="${UE_IOS_WORK:-$HOME/UEBuild/{{PROJECT_NAME}}}"`）：

1. **唯一基础引擎副本**（`$UE_IOS_WORK/EngineWork/UE4Compat`）：保留官方安装原样，在此独立副本中串行应用跨平台补丁、重建 Mac UBT/UAT 并编译 Mac Editor；
2. **目标隔离派生副本**：真机（`DeviceIOS`）与模拟器（`SimulatorIOS`）的专项补丁、中间产物、日志与归档互相隔离；
3. **禁止回灌污染共享仓库**：根仓库源码更新后逐文件同步到隔离目录并复核；**严禁**把转换后的 `.a`/framework、模拟器 Shader 或 Mac 临时生成的 `Build.cs` 拷回共享仓库的 Windows 分支。

---

## 2. 构建规则、插件与跨平台边界

1. **保护 `PreBuildSteps` 与平台模板**：
   - Mac 宿主的 `PreBuildSteps` 可能复制独立模板（如 `IOS_Dev/*.Build.cs`）。任何新增公共依赖或插件适配必须检查是否同时影响 Windows 模板与 Mac/iOS 模板，避免一端修绿、另一端编挂。
2. **第三方库切片与 Mach-O 平台核验**：
   - 使用 `lipo -info` / `vtool` 核查静态库与嵌入 framework 的架构切片；
   - **iOS arm64 真机库、iOS arm64 模拟器库、Mac arm64/x86_64 库彼此不可互换**，也不可通过仅重签将真机 IPA 变成模拟器 IPA（反之亦然）。
3. **禁止盲跑历史构建/上传脚本**：
   - 老项目常遗留硬编码旧 Xcode、旧 `/Users/Shared/...`、Jenkins 或 FTP 上传的历史 shell 脚本；未逐行审计前严禁执行，防止意外触发外网上传或清目录。
4. **TLS 与网络安全**：
   - 移植账号/支付网络层时必须保留完整的证书链与主机名校验，严禁通过关闭 TLS 验证绕过编译或运行错误。

---

## 3. 资源 Cook、渠道热更与跨端差异排查

1. **必须从同一源提交分别 Cook**：
   - Android 通常使用 GLSL + ETC2，iOS 使用 Metal 着色器 + ASTC（或 PVRTC）。**严禁把 Android 已 Cook 的 `.uasset`/`.uexp` 或 Pak 直接装入 iOS 包或推送到 iOS 热更目录**。
2. **双渠道热更清单独立核验**：
   - 若 Android 与 iOS 使用独立 CDN 渠道目录（如 `google` vs `apple`），遇到“iOS 画面阴影/暗部、字体、商店价格或活动表现与 Android 不一致”时，**必须先比对两端线上热更清单版本与基础包差异，再排查渲染或业务代码**。
3. **仅重签 vs 重新 Cook**：
   - 仅替换签名描述文件/开发团队重签已有真机包时，无需重编引擎；
   - 一旦修改启动皮肤、配置表或蓝图资产，必须重新 Cook/Stage 并验收新包，禁止沿用旧母包冒充新版本验收。

---

## 4. iOS 真机运行高频陷阱自检清单

1. **UObject 数量上限差异**：UE4 默认 iOS 的 `MaxObjectsNotConsideredByGC` / `UObject` 池上限常远低于桌面与 Android，需检查 `Config/IOS/IOSEngine.ini` 与冷启动日志中的 `Presizing for max` 数值是否满足大型项目需求。
2. **刘海屏 / 安全区（SafeZone）**：HUD Canvas 应基于引擎 SafeZone 补偿机制自适应，禁止按具体机型分辨率硬编码像素偏移。
3. **高版本 iOS SDK 与 UE4 内存分配器冲突**：较新 Xcode/iOS SDK 的 `libc++` ABI 内联实例化可能与 UE4 全局 `operator new/delete`（`FMemory`）在特定系统版本上产生跨分配器释放崩溃；排查定位必须以 `.ips` 崩溃报告中的真实调用栈和 Build UUID 为准，且**记录已验证无效的修复尝试，防止团队其他 AI 重复踩坑**。
4. **真机日志读取规范**：
   - 高版本 iOS 系统日志（syslog）常将 UE 日志打码为 `<private>`，不能仅凭 syslog 断定业务流程；
   - 应通过容器文件工具拉取应用沙盒内 `Documents/<Project>/Saved/Logs/*.log` 与对应 `.ips` 崩溃报告及匹配 `dSYM` 交叉定位；
   - `xcrun devicectl` 适用于 iOS 17+，低版本设备排查需使用 `libimobiledevice` 工具集（注意区分 USB 与无线连接设备）。

---

## 5. 签名隐私与交接汇报要求

- **严禁提交或泄露**：个人/企业 `.p12`、`.mobileprovision`、私钥、口令、认证 Token、设备唯一标识及含明文凭证的完整认证日志。
- **如实分级汇报**：分别写明源码 commit、工具链版本（`sw_vers`、`xcodebuild -version`、SDK 版本）、Cook 来源、归档 SHA-256、签名身份、安装、冷启动、权限、媒体、登录、进场、匹配 `dSYM` 及未测范围。
