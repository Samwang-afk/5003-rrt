## 5003 RRT File Search Tool v1.0.0

单文件、零依赖的 DSM File Station 只读检索工具。支持关键词 / 正则 / `like()` / 节点深度 / 部门方向键选择，带进度条、断点续搜、断点续传下载。

### 下载

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows x64 | `5003-rrt-windows-x64.zip` | 解压即用，**已内置 Node 运行时**，无需联网 |
| macOS Apple Silicon | `5003-rrt-macos-arm64.tar.gz` | 解压后双击 `安装.command`，**已内置 Node arm64** |
| 任意平台（已装 Node 18+） | 仓库根目录 `5003-rrt.mjs` | 直接 `node 5003-rrt.mjs` |

### Windows

```
解压 → 双击 5003-rrt.cmd
或：5003-rrt.cmd --host 10.98.90.51 --port 5001
```

### macOS

```
tar xzf 5003-rrt-macos-arm64.tar.gz
cd 5003-rrt-macos-arm64
双击 安装.command      （首次可能需右键 → 打开）
```

### 关键能力

- 部门方向键选择：`↑↓` 移动、`←/→` 选中、`回车` 开始
- 检索语法：`试卷/G12`（OR）、`试卷+G12`（AND）、`re:\.xlsx$`、`like(%期中%)`、`p:2024/审计`、`@2`（深度）
- 首次遍历建索引（存本机），之后毫秒级；中断可续
- 下载支持 Range 断点续传、大小校验
- 只读：只调用 info / list / download / checkpermission / search

### 校验

`SHA256SUMS` 在仓库根目录。
