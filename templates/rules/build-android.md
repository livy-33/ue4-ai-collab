---
trigger: model_decision
description: UE4 Android（ARMv7/ARM64）工具链与 Gradle 依赖固定、Android 11+ 分区存储红线、团队统一调试签名、交付 APK 命名与上传门禁规范
---

# Android 构建、签名与交付规范（UE {{UE_VERSION}}）

新机器初始化或 C++ 反射改动导致 Cook 需刷新宿主模块时，需先满足 `.agents/rules/build-win64.md` 中的宿主编辑器与引擎补丁前提；若项目在 `ue4-collab.config.json` 中将 `defaultBuildPlatform` 设为 `Android`，日常 Android 增量开发默认**不编译宿主编辑器**（仅在明确要求本机/网络调试、PIE 或蓝图调整时按需编译）。构建前先核对 `.agents/rules/local-environment.md` 中的本机 SDK/NDK/JDK/Gradle 快照。

---

## 1. 工具链隔离与 Gradle 依赖固定

1. **显式注入进程级工具链变量**：不要依赖系统全局旧版 `JAVA_HOME`、`GRADLE_HOME` 或注册表默认值；在同一构建脚本/进程内显式设置 `ANDROID_HOME`、`NDKROOT`、`JAVA_HOME`、`GRADLE_USER_HOME` 等变量，避免不同终端会话环境漂移。
2. **防止 `Dynamic Version` 破坏跨机器可复现性**：
   - 老版 UE4 生成的 Gradle 脚本常含 `+` 动态版本或指向已下线仓库（如 JCenter）。
   - 新机器或 CI 构建应使用独立的任务专用 `GRADLE_USER_HOME`，并通过外部 `init.gradle` + 依赖版本基线快照固定 `debugCompileClasspath` / `debugRuntimeClasspath`（注意：**Development 依赖快照不自动覆盖 Shipping / Release 依赖**，严禁为修绿构建而静默改写锁定基线）。
3. **谨慎处理缓存与临时盘符**：
   - 不要清空现成可用的离线依赖缓存，也不要在多人共享缓存目录中偷偷写入 `init.d` 影响其他任务；
   - UE4 的 `rungradle.bat` 在 Windows 上可能使用 `subst` 映射空闲盘符规避长路径，如遇盘符冲突应先缩短路径并核查占用，切勿擅自取消用户已有的盘符映射。
4. **切换 ABI（ARMv7 ↔ ARM64）必须隔离中间产物**：
   - 切换 `bBuildForArmV7` / `bBuildForArm64` 时，先备份或隔离 `Intermediate/Android/APK`，逐一审计所有插件与第三方 SDK 的原生 `.so`/`.a` 是否具备对应 ABI 切片及匹配 STL/NDK ABI，绝不能只改 `.ini` 布尔值就宣称支持 ARM64。
   - 若临时修改 `Config/DefaultEngine.ini` 执行单次构包，必须在脚本 `try/finally` 中按原字节完整还原并检查 `git diff`。

---

## 2. Android 11+（`targetSdkVersion >= 30`）运行时持久化红线

当项目 `targetSdkVersion >= 30` 且未开启 `bUseExternalFilesDir=true` 时，UE4 默认会将 `FPaths::ProjectSavedDir()` / `FPaths::GameSavedDir()` 映射到公共外部存储根目录（`/storage/emulated/0/UE4Game/...`）。在 Android 11–15 分区存储（Scoped Storage）下：
- `WRITE_EXTERNAL_STORAGE` 与 `requestLegacyExternalStorage` 均会失效，建目录与写文件会被系统静默或直接拒绝；
- 该问题在 **Windows PIE 下完全不可见**，极易漏测。

**硬性规范**：凡客户端业务需要在运行时本地读写持久化文件（配置、引导状态、断点缓存、交易/支付未决日志等），**严禁**直接使用 `FPaths::ProjectSavedDir()` / `GameSavedDir()`，必须统一通过项目封装的应用专属外部沙盒路径接口（Android 下对应 `GExternalFilePath`，即 `/storage/emulated/0/Android/data/<PackageName>/files`，免存储权限即可稳定读写）。

---

## 3. 团队统一测试签名与防误用门禁

1. **签名私钥严禁入 Git 仓库**：`*.keystore`、`*.jks`、签名口令绝对禁止提交到代码库或写在交接文档与日志中（由 `.githooks/pre-commit` 自动拦截）。
2. **使用团队统一 Development Keystore**：不同机器自动生成的默认 `~/.android/debug.keystore` 指纹不同，会导致测试机无法覆盖安装。
   - 签名前核对 `.agents/rules/local-environment.md` 中登记的外置团队 keystore 路径；
   - 签名后必须运行校验并核对证书指纹：
     ```bash
     zipalign -c -p 4 <final.apk>
     apksigner verify --verbose --print-certs <final.apk>
     ```
   - 若本机缺少团队签名文件，必须明确告知用户无法覆盖安装，**绝不允许擅自卸载测试机上的旧包**（避免丢失测试账号/存档数据）。

---

## 4. 交付 APK 统一命名与上传前门禁

1. **命名规范**（默认格式，具体以 `ue4-collab.config.json` 为准）：
   ```text
   {{PROJECT_NAME}}-dev<YYMMDDHHmm>-<简短描述>.apk
   ```
   - `<YYMMDDHHmm>` 为 10 位本地时间戳，`<简短描述>` 仅使用小写 ASCII 字母、数字与 `-`；
   - **不得为改文件名去修改 `.uproject`、模块名、Gradle 工程名或 Android 包名**，应在 `zipalign` + `apksigner` 完成后重命名/复制最终交付文件，并对该最终文件重新执行校验和 SHA-256 计算。
2. **分发/上传前强制门禁**：
   - 文件名严格匹配交付正则（禁止把 `unsigned.apk`、`aligned.apk`、`app-debug.apk` 等中间产物上传到共享盘/测试平台）；
   - `zipalign` 与 `apksigner verify` 通过，且证书 SHA-256 与团队测试基线一致；
   - 检查包内 `lib/<ABI>/libUE4.so`、第三方 `.so`、DEX 及 `assets/main.obb.png`（如有）完整且符合目标 ABI；
   - 严禁在 AI 生命周期 `PostToolUse` 钩子中同步上传数百 MB 大包（易超时阻塞或误传中间产物）；若需防遗漏，统一采用 `Stop` 轻提醒 + 显式流式上传脚本。

---

## 5. 分阶段验收清单（不得跳级宣称）

- [ ] **原生编译**：UBT 退出码 0，目标 `Binaries/Android/*.so` 已刷新；
- [ ] **Gradle 打包**：`assemble` 退出码 0，C++ 成功不等于 Java/JNI 类已正确打入 DEX；
- [ ] **资源 Cook/Stage**：明确说明是全量新 Cook、增量 Cook 还是复用历史基包；
- [ ] **静态包体检**：`zipalign`、`apksigner verify`、`aapt dump badging`（包名/ABI/图标/SDK）与 SHA-256；
- [ ] **真机/模拟器运行**：安装覆盖、冷启动、权限、媒体、登录、热更下载、核心场景；若排查 x86 模拟器（如 32 位转译层 Houdini）闪退，先核对崩溃 ABI 与堆栈是否落在模拟器转译层系统库（如 `libtcb.so`），避免误判为 `libUE4.so` 业务 Bug。
