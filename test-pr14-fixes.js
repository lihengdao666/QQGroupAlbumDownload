/** PR #14 发布前回归测试：ZIP 响应安全校验、Cookie 隔离、照片列表错误传播 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const Module = require("module");
const AdmZip = require("adm-zip");
const { Readable } = require("stream");

const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64"
);

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  ✔", name);
  } else {
    fail++;
    console.log("  ✘", name, extra === undefined ? "" : extra);
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qqalbum-pr14-fixes-"));
const zip = new AdmZip();
zip.addFile("album/safe.jpg", TINY_JPEG);
const zipBuffer = zip.toBuffer();

const state = {
  apiResponse: null,
  postResponder: null,
  zipDownloads: 0,
  downloadRequests: [],
  requestedUrls: [],
  listRequests: 0,
};

const fakeAxios = {
  async get(url, opt = {}) {
    const target = String(url);
    state.requestedUrls.push({ url: target, headers: opt.headers || {} });
    if (target.includes("groupphoto/index")) {
      return { data: '<html><script>window.g_qzonetoken="FAKE_TOKEN_123456";</script></html>' };
    }
    if (target.startsWith("https://download.qq.com/")) {
      state.zipDownloads++;
      state.downloadRequests.push({ url: target, headers: opt.headers || {} });
      return {
        data: zipBuffer.buffer.slice(
          zipBuffer.byteOffset,
          zipBuffer.byteOffset + zipBuffer.byteLength
        ),
      };
    }
    if (opt.responseType === "stream") {
      return { data: Readable.from([TINY_JPEG]) };
    }
    return { data: "" };
  },
  async request() {
    return { status: 200, data: state.apiResponse };
  },
  async post() {
    state.listRequests++;
    if (state.postResponder) return state.postResponder();
    return { data: { data: { photolist: [] } } };
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return { ipcMain: { handle() {} }, dialog: {}, shell: {} };
  }
  if (request === "axios") {
    return { default: fakeAxios };
  }
  return origLoad.apply(this, arguments);
};

const ipc = require("./ipcMain.js");
const qqCore = require("./qqCore.js");

(async () => {
  console.log("\n[1] ZIP 响应只接受可信 JSON/JSONP + QQ 域名");
  state.apiResponse =
    '<html><script src="https://evil.example/error.js"></script>forbidden</html>';
  let zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok("错误 HTML 不会被提取出 URL", zipUrl === "", zipUrl);
  ok(
    "未请求 HTML 里的任意外域地址",
    !state.requestedUrls.some((it) => it.url.includes("evil.example")),
    state.requestedUrls.map((it) => it.url).join(",")
  );

  state.apiResponse = { data: { downloadUrl: "https://evil.example/archive.zip" } };
  zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok("结构化响应里的非可信域名也会被拒绝", zipUrl === "", zipUrl);

  state.apiResponse = {
    data: { downloadUrl: "https://download.qq.com.evil.example/archive.zip" },
  };
  zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok("后缀伪装域名不会通过白名单", zipUrl === "", zipUrl);

  state.apiResponse = JSON.stringify({
    data: { downloadUrl: "https://download.qq.com/archive.zip?sig=ok" },
  });
  zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok(
    "合法 JSON 字符串可以正常解析",
    zipUrl === "https://download.qq.com/archive.zip?sig=ok",
    zipUrl
  );

  state.apiResponse =
    'shine2_Callback({"data":{"downloadUrl":"http://download.qq.com/archive.zip"}});';
  zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok(
    "合法 JSONP 可解析，HTTP 会升级为 HTTPS",
    zipUrl === "https://download.qq.com/archive.zip",
    zipUrl
  );

  state.apiResponse = "https://download.qq.com/not-json-or-jsonp.zip";
  zipUrl = await ipc.getAlbumZipUrl("123456", "album-sec", "安全测试");
  ok("纯文本 URL 不再被接受", zipUrl === "", zipUrl);
  ok(
    "整个过程没有向 evil.example 发起请求",
    !state.requestedUrls.some((it) => it.url.includes("evil.example")),
    state.requestedUrls.map((it) => it.url).join(",")
  );

  console.log("\n[2] ZIP 下载不携带 QQ Cookie");
  qqCore.setCookies("p_skey=TOP_SECRET; uin=o12345");
  state.apiResponse = { data: { downloadUrl: "https://download.qq.com/archive.zip" } };
  const userDir = path.join(tmpRoot, "secure");
  fs.mkdirSync(userDir, { recursive: true });
  ipc.setDownloadDir(userDir);
  const secureTask = new ipc.AlbumTask(
    "123456",
    "album-cookie",
    1,
    "Cookie隔离",
    new Date(2023, 5, 18).getTime()
  );
  await secureTask.run();
  const downloadRequest = state.downloadRequests[state.downloadRequests.length - 1];
  ok("可信地址可以正常下载 ZIP", state.zipDownloads === 1 && secureTask.runStatus === "finish");
  ok("下载请求头没有 Cookie", downloadRequest && !("Cookie" in downloadRequest.headers));
  ok("下载请求头没有 cookie", downloadRequest && !("cookie" in downloadRequest.headers));

  console.log("\n[3] 照片列表异常必须返回 error，正常空页仍为 success");
  state.postResponder = null;
  let listResult = await ipc.getPatchAlbum("123456", "album-list", 0);
  ok(
    "明确的空 photolist 仍为成功",
    listResult.status === "success" && Array.isArray(listResult.data) && listResult.data.length === 0,
    JSON.stringify(listResult)
  );

  state.postResponder = () => ({ data: { code: -3000, message: "service busy" } });
  listResult = await ipc.getPatchAlbum("123456", "album-list", 0);
  ok("业务错误对象返回 error", listResult.status === "error", JSON.stringify(listResult));

  state.postResponder = () => ({ data: { data: {} } });
  listResult = await ipc.getPatchAlbum("123456", "album-list", 0);
  ok("photolist 字段缺失返回 error", listResult.status === "error", JSON.stringify(listResult));

  state.postResponder = () => ({ data: { data: { photolist: null } } });
  listResult = await ipc.getPatchAlbum("123456", "album-list", 0);
  ok("photolist 不是数组返回 error", listResult.status === "error", JSON.stringify(listResult));

  state.postResponder = () => ({ data: "<html>login expired</html>" });
  listResult = await ipc.getPatchAlbum("123456", "album-list", 0);
  ok("HTML 错误页返回 error", listResult.status === "error", JSON.stringify(listResult));

  state.postResponder = () => ({ data: { code: -3000, message: "service busy" } });
  const before = state.listRequests;
  const errorTask = new ipc.AlbumTask(
    "123456",
    "album-error",
    2,
    "接口错误",
    new Date(2023, 5, 18).getTime(),
    false
  );
  await errorTask.run();
  ok("任务会重试 3 次而不是一次成功空页", state.listRequests - before === 3, state.listRequests - before);
  ok("持续失败后任务状态为 error", errorTask.runStatus === "error", errorTask.runStatus);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("测试异常：", e);
  process.exit(1);
});
