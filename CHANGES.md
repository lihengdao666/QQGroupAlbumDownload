# QQGroupAlbumDownload 改造说明

基于 https://github.com/lihengdao666/QQGroupAlbumDownload （main 分支）改造。

## 一、需求对照

| 需求 | 实现情况 |
| --- | --- |
| 改成通过批量下载（整册打包 ZIP）下载照片 | 已实现。小相册优先调 `cgi_arch_photo_v2` 拿整册 ZIP，解压后落盘；大相册（>500 张）跳过打包直接并发逐张 |
| 无法完成则用老方式下载 | 已实现。打包接口失败/返回空/解压异常/无可识别文件，自动回退逐张下载 |
| 相册标题前面增加上传时间 | 已实现。目录名 = `日期前缀 + 标题` |
| 相册标题里有时间则保留标题的时间 | 已实现。标题自带完整日期时不再重复加前缀 |
| 标题时间不完整则用上传时间补充完整 | 已实现。只有年/年月/月日时，缺失部分取相册上传时间 |
| 照片没有拍摄时间则按上面的时间写入 EXIF | 已实现。无 EXIF 拍摄时间的 JPEG 写入 `DateTimeOriginal`，并设置文件时间 |

## 二、改了哪些文件

```
ipcMain.js                      主流程：打包接口、zip 解压、回退、目录命名、EXIF
timeUtils.js                    新增：时间解析 + EXIF 读写
package.json                    新增依赖 adm-zip、piexifjs
src/components/SelectAlbum.vue   相册列表新增「上传时间」列
README.md                       功能与时间/EXIF 规则说明
test-time-exif.js               自测：时间解析、EXIF 写入、zip 结构
test-albumtask.js               自测：zip 优先 / 失败回退 两条路径
```

## 三、关键实现

### 1. 整册打包（ZIP 优先）

QQ 群相册的整册打包接口：

```
POST https://h5.qzone.qq.com/proxy/domain/app.photo.qq.com/cgi-bin/app/cgi_arch_photo_v2
     ?g_tk=...&qzonetoken=...
body: uin / hostUin=-1 / albumid / hostid=群号 / albumName / appid=422 / selectMode=1 ...
返回: data.downloadUrl  →  ZIP 下载地址
```

要点：
- 该接口要 `qzonetoken`，程序会先抓群相册页面 HTML 用正则取 `g_qzonetoken`，缓存 10 分钟；
- 网关对参数位置敏感，内置 5 种请求形态轮询（票据在 URL+参数在 body、显式 Content-Type、
  全部在 query、POST 空 body、直连 `app.photo.qq.com`），任一成功即用；
- 失败（403/HTML/无 downloadUrl）直接视为不支持，走回退，不会卡住任务；
- **大相册保护**：相册总张数 > `ZIP_MAX_PHOTOS`（500）时不走打包，直接并发逐张下载。
  上游实测几万张的大相册触发整册打包会让 QQ 服务器假死无响应，加阈值规避；
- **超时收紧**：打包接口请求 20s、ZIP 下载地址下载 45s（原 180s），避免长时间无响应。

### 2. ZIP 解压

用 `adm-zip` 在内存中解压，只保留图片/视频扩展名，跳过目录和其它文件。
文件名做非法字符清理；中文乱码或空名时用 `photo_0001.jpg` 这类序号兜底；同名自动加序号。

### 3. 回退逐张

保留原有逻辑（`getPatchAlbum` 翻页 + 逐张下载），只把目录名换成带时间前缀的目录，
并在每张下载完成后补 EXIF。

顺带修了一个原有隐患：下载用 `stream.pipe(fileSteam)`，以前在 `stream` 的 `end` 就回调，
此时文件可能还没写完。现在改为等写入流 `finish` 再返回，否则紧接着读文件会读到空内容。

### 4. 相册目录命名

规则见 README 的表格。举例：

```
春游                + 上传 2023-06-18  →  2023-06-18 春游
2023-01-05 春游     + 任意             →  2023-01-05 春游
2023-01 一月        + 上传 2023-06-18  →  2023-01-18 2023-01 一月
1月5日 小聚         + 上传 2023-06-18  →  2023-01-05 1月5日 小聚
```

支持标题写法：`2023-01-05`、`2023/1/5`、`2023.01.05`、`2023年1月5日`、`20230105`、
`2023-01`、`2023年`、`二〇二三年`、`1月5日`。

上传时间来源优先级：相册列表的 `createtime/uploadtime/modifytime` 等字段 →
取不到时用照片列表里第一张照片的 `uploadtime` 推断 → 都没有则不加前缀（不瞎猜）。

### 5. EXIF 补齐

每张 JPEG 按以下顺序决定时间：

1. 已有 `EXIF DateTimeOriginal / DateTimeDigitized / DateTime` → 原样保留，不覆盖；
2. 文件名含时间（如 `IMG_20230105_123456.jpg`）→ 用文件名时间；
3. 都没有 → 用相册最终时间写入上述三个 EXIF 字段。

同时用 `fs.utimes` 把文件修改时间设为同一时间，便于按时间排序。
非 JPEG（PNG/HEIC 等）只设置文件时间，不写 EXIF（格式不支持）。

## 四、怎么用

### 直接改源码

把上面「改了哪些文件」里的文件覆盖到你的仓库，然后：

```bash
npm install          # 新增了 adm-zip、piexifjs
npm run serve        # 开发调试
# 打包走仓库 CI：push tag 后 GitHub Actions 自动构建并发布 Release
```

> 注意：如果你本机的 `~/.npmrc` 里 registry 写错了（本机就是
> `registry="[https://registry.npm.taobao.org]"`，带方括号和引号，非法），
> 会出现 `npm error code ERR_INVALID_URL`。改成 `registry=https://registry.npmmirror.com` 即可。

### 自测

```bash
node test-time-exif.js    # 28 项
node test-albumtask.js    # 19 项
```

### 打包

本仓库已配置 GitHub Actions（`build.yml`）：push tag 后 CI 自动构建 Windows/macOS 产物并发布 Release。
不需要本地打包脚本（改造初版的 `打包便携版.cmd` 已移除）。

本地调试仍可手动构建前端：

```bash
npx vue-cli-service build
```

## 五、已知限制

1. **打包接口有频率限制**：相册多时建议分批选；超过 500 张的大相册直接走并发逐张下载，
   不走打包接口，避免 QQ 服务器假死；失败也会自动回退，不会丢数据。
2. **打包接口需要有效登录态**：Cookie 过期会 403，此时同样回退逐张。
3. **ZIP 内文件名可能是 GBK**：`adm-zip` 按 UTF-8 解析，中文名可能乱码，
   已做「乱码/空名 → 序号兜底」，不影响图片内容和 EXIF 写入。
4. **只有 JPEG 能写 EXIF**：PNG/HEIC 只改文件时间。
5. **上传时间依赖接口字段**：不同版本接口字段名可能变，已做多字段兜底；
   若全部取不到，目录名不加时间前缀，照片 EXIF 也不写（不会写入错误时间）。

## 六、验证结果

- `test-time-exif.js`：28 项全通过（12 种标题写法、目录名规则、EXIF 写入/跳过、zip 结构、
  非 JPEG 跳过、文件名取时间）。
- `test-albumtask.js`：27 项全通过，覆盖
  ① ZIP 成功路径（不触发逐张、txt 被过滤、文件名时间与相册时间分别写对）；
  ② ZIP 失败回退（确实逐张、计数正确、EXIF 也补上）；
  ③ 状态机（等待/完成/状态文案）；
  ④ 相册无上传时间时从照片列表推断出时间并落到对应目录；
  ⑤ 大相册（600 张）跳过打包接口、直接并发逐张且文件正常落盘；
  ⑥ 关闭 ZIP 开关后小相册也强制并发逐张（上游反馈收尾新增）。
- `SelectAlbum.vue` 通过 `@vue/compiler-sfc` 模板与脚本编译校验。

## 七、上游反馈收尾（PR #14 合并前）

针对维护者 lihengdao666 在 PR #14 的补充意见（2026-12-15）做了三点调整：

1. **adm-zip 升级到 0.6.1**：`package.json` 依赖由 `^0.5.16` 改为 `^0.6.1`，
   并同步 `package-lock.json`。旧版本有安全问题及内存崩溃问题。
2. **「尝试 ZIP 打包下载」可选框**：选择相册页新增 `el-checkbox`，默认勾选。
   勾选状态经 `SelectAlbum → App → DownloadPage → preload → createDownloadAlbum → AlbumTask` 传递；
   `AlbumTask` 新增 `useZip` 字段（第 6 参，缺省视为 `true`，兼容旧调用与自测）。
   `run()` 中打包分支条件增加 `this.useZip &&`：关闭后无论相册大小都走并发逐张下载。
3. **README 增加贡献者署名**：新增「贡献者」段落致谢 ufxyufxy。

自测新增第 6 组：关闭 ZIP 开关后小相册也强制并发逐张（4 项）。

## 八、发布前安全与稳定性修复（v0.1.7）

1. **ZIP 下载地址安全校验**：只从接口返回的合法 JSON / JSONP 中读取 `downloadUrl`，
   不再用正则从错误 HTML 或纯文本中提取 URL；下载地址必须是可信腾讯/QQ 域名的 HTTPS 地址。
   ZIP 压缩包下载请求不再携带 QQ Cookie，校验失败时自动回退逐张下载。
2. **照片列表错误不再被当作成功空页**：`getPatchAlbum` 仅在 `data.data.photolist`
   明确为数组时返回成功；业务错误对象、字段缺失、HTML 错误页等返回 `error`，
   让上层继续重试 3 次并正确暴露错误状态。
3. 新增 `test-pr14-fixes.js`（18 项），覆盖错误 HTML、不可信域名、JSON/JSONP、
   Cookie 隔离、空列表、错误对象、字段缺失、非数组响应及重试状态机。

## 九、应用图标恢复（v0.1.8）

1. 修复打包图标误用 Vue 默认 Logo 的问题：改用仓库根目录原始应用 Logo（云朵下载图标）
   重新生成 `build/icon.png` 与 `build/icon.ico`。
2. `build/icon.png` 为 512×512 RGBA PNG；`build/icon.ico` 包含
   16/24/32/48/64/128/256 共 7 个 RGBA 尺寸，供 Windows 可执行文件嵌入。
3. 不修改业务功能，仅恢复应用打包图标资源并更新版本号。
