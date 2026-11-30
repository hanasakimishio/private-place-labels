# 给现有项目的开发者模板

各目录可独立取用。示例数据均为虚构，域名占位符须换成部署者自己的入口。

| 模板 | 从哪里开始 | 宿主需要接入的部分 |
| --- | --- | --- |
| [专用入口](privacy-entry/entry.mjs) | 创建固定 HTTPS 源站与严格的“方法 + 路径”允许列表，验证完路径才发送业务请求 | 当前用户授权、真实的中继路径探测、源站访问控制 |
| [日志与 AI 视图](logs/login-records.mjs) | 默认预览已确认事件，显式应用时仅清除该账号这些行的来源 IP | 登录表字段映射、运维授权、备份与系统归档的权限 |
| [VPS 授时](clock/server-time.mjs) | `clockResponse` 提供服务器时刻，`createDisplayClock` 根据回执及经过的时间推进显示 | 所有账号配置同一个 IANA 时区，数据库按日查询、导出、定时任务沿用同一规则 |
| [媒体副本](media/upload.mjs) | 上传入口先 `await makeShareCopy(file)`，仅将返回的副本添加到表单 | 支持格式、设备能力、文件大小、视频依赖和实际收到的文件检查 |
| [健康字段与通知](health/projection.mjs) | 通过 `projectHealth(reading, permitted)` 生成最小上报，通过 `privatePushMessage()` 生成通用通知 | 原生授权与采集、按账号授予助手读取权限、实际成功回执与通知订阅 |

## 专用入口与日志

宿主要显式注入经中继发送的 `send` 函数。路径验收回调的第二个参数带有同一个 `send` 和固定源站，让测试挑战与实际业务走相同链路。两者都不应另设直连回退。

`createPrivateEntry` 只允许配置好的目的地。`enrolled(request)` 验证客户端后，返回 `{ credential, userToken, browserScope }`。`userToken` 是给固定源站的短期、按账号授权的令牌。`originToken` 只证明中继身份。源站分别验证这两种凭据，再决定可读数据范围。Cookie 客户端还需传入宿主登录下发的 `X-Place-Scope`。

`verifyPath(request)` 要接入真实部署的验收逻辑。用不含任何个人内容的随机挑战，从受信任的源站接入层核对连接来源和各转发头中只出现预期的中继值，并验证响应属于本次挑战。预期中继值由部署者根据提供商与路由确定。验证不通过时返回 `false`，模板返回 503。新建请求时使用允许列表，跳转响应会被拦住。提供商可以重新添加来源头，需在源站复核。边缘运营者仍能看到来访 IP。分别测首次打开、换网、上传和通知跳转。 [Cloudflare 请求头说明](https://developers.cloudflare.com/fundamentals/reference/http-headers/)

`redactConfirmed(db, account, ids)` 只预览，传入 `{apply:true}` 才更新。任何事件与账号不符会回滚整批。助手只用 `visibleLogins` 读取授权账号的时间与结果。SQLite 的只读连接仍可能读出原表，请使用受限 API 或只含脱敏数据的独立数据库。轮转日志、边缘日志、错误追踪与备份分别核对读取账号、保留期和实际恢复后的权限。

[源站观测判断示例](privacy-entry/source-check.mjs) 接受受信边界确认的连接对端和已拆分的来源字段。两个允许列表分别配置。用一次性随机挑战关联边缘与源站的响应，源站从受信任反代或套接字取得对端。不要接受来访客户端自报的观测或布尔结果。

## 媒体上传

```js
import { makeShareCopy } from './media/upload.mjs';

// In an existing upload action, send only the new copy.
const share = await makeShareCopy(selectedFile);
const form = new FormData();
form.append('file', share, share.name);
```

JPEG、PNG 和设备可解码的 HEIC 在本机绘制为新的 JPEG，使用中性文件名。透明图以白底导出，动图仅保留一帧，最长边 4096 像素。不能安全处理时让错误返回到界面。图像内容、语音和画面地标仍由用户决定是否分享。

需要 MOV 和 MP4 的宿主，在 `media/` 运行 `npm ci`，把 `private-movie.ts` 加入构建。传入 `{ movie: privateMovieFile }` 后，共用封装器从支持的音视频轨重建 MOV。缺少处理器、容器或编码不支持、资源不足时停止。Web 版本会在内存中生成副本，大小上限可按机型调低。Mac 的 [HEICCopy.swift](media/HEICCopy.swift) 可把单张静态照片另存为 HEIC。媒体模板可选依赖 [Mediabunny](https://github.com/Vanilagy/mediabunny) 使用其自身的 MPL-2.0 许可证。

## 健康与时间

依据原生授权逐项构建 `permitted`。模板覆盖步数、心率、HRV、血氧、睡眠分期与腕温。Apple 的 SDNN 与 Health Connect 的 RMSSD 使用不同字段。腕部绝对温度和相对基线的差值也分开。来源应用、设备和时区偏移不进入输出。睡眠等事件保留真实起止，服务端另记接收时间。缺少读数时保留空缺。

iOS 的健康适配器应接入 HealthKit，安卓应核对手机上的 Health Connect 和厂商实际写入的类型。PWA 可展示经过授权的摘要。若原生后台同步目标为半小时，要显示服务端最后一次成功接收时间。网络、省电和系统调度均可能延迟。通知可只写“新消息”，点开后再通过专用入口验证身份。iPhone 主屏幕网页推送需由用户操作授权。 [Apple HealthKit](https://developer.apple.com/documentation/healthkit/setting-up-healthkit) · [Android Health Connect](https://developer.android.com/health-and-fitness/health-connect/get-started) · [Apple 网页推送](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

[逐项验收与数据清单](../docs/verification.md)
