# Tether 0.2.5

- 修复流式输出时上翻历史消息抽搐：引入统一滚动跟随状态机（`chatScroll.ts`），用户触摸、拖动及惯性期间禁止 JS 自动回底与位置拉扯，分离 MVCP 原生历史锚定与流式正文补偿，保留长回答阅读位置与键盘高度补偿。
- 恢复 Android 原生部分文字选中与复制：全面启用消息、Markdown、表格与卡片内文字 `selectable`，移除正文外层长按抢占并保留底部全文复制/源码/更多操作按钮；新增 `TetherSelectableContainer` 原生视图容器阻止倒置 `FlatList` 焦点跳转。
- 修复图片上传失败：补齐 `expo-file-system` 直接依赖以修复 Android `AppDirectories` 未自动链接崩溃；根据 Base64 文件头（JPEG/PNG/WebP/GIF）自动识别真实 MIME 并统一处理拍照与相册路径，同时校验多图 Base64 总大小上限。
- 正式包版本码为 9（v0.2.5），提供通用 APK、`arm64-v8a` APK 与宿主插件 ZIP 及各自 SHA-256 校验文件。
