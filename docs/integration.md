# 接入现有应用

## 身份与读取范围

宿主对每个请求验证登录或授权，可以返回 `null` 拒绝访问。通过后返回下列字段。

| 字段 | 值或用途 |
| --- | --- |
| `accountId` | 服务端确认的数据所属账号。通过会话或助手的授权映射取得。不要采用查询参数、表单或客户端自报的账号 |
| `access` | `owner` 可以发布与撤回，`reader` 只读这个账号 |
| `credential` | 已验证的 Cookie 会话填 `cookie`，已验证的设备或助手令牌填 `token` |
| `browserScope` | Cookie 会话必填。宿主为这个账号生成并稳定保留的非秘密随机代号，8～128 位英数字、短横线或下划线，避免邮箱与姓名。用同一值初始化网页客户端 |

Cookie 请求需要匹配 `X-Place-Scope`，写操作还需要匹配配置的公网 `Origin`。这样，切换账号后的旧标签页也无法替新账号执行待撤回操作。令牌由宿主验证所属账号、有效期和授权。应将助手登记为 `reader` 并只暴露读接口。保护数据库、备份和调试日志的账号权限，在入口限制请求频率和数据量。接口不会替宿主隐藏连接 IP，部署方法见[专用入口模板](../templates/README.md)。

## HTTP 接口

| 方法和路径 | 用法 |
| --- | --- |
| `POST /place-labels/ticket` | 空请求体。返回 `{"ticket":"…" }`。一张票限当前账号、一次写入、两分钟内使用。再次出票会替换前票 |
| `PUT /place-labels` | 只接收 JSON 字段 `label` 与 `ticket`。服务端授予记录时间，拒绝多余字段、失效票据或过大的请求 |
| `GET /place-labels` | 返回 `empty`、`shared` 或 `stale`。共享时有 `label` 和服务端 `updatedAt`。满六小时未更新时 `label` 为空 |
| `DELETE /place-labels` | 空请求体，立即删除该账号当前行及尚未使用的票据。重复撤回安全 |

所有响应都使用 `private, no-store`。配置 CDN 与 Service Worker 跳过这些请求。过期只遮住旧标签，底层行保留到撤回、替换或宿主的保留期清理。账号注销时也应删除这行。多个经授权的设备共用同一账号的最新状态。撤回使此前签发的票据作废，另一台仍开启共享的设备可以在之后主动申请新票并发布。

## 安卓与苹果 PWA

- 手动按钮只调用 `shareManual`。需要自动匹配时，让用户开启定位，再从前台调用 `refresh(localRules)`。规则参数是本地数组，每项含 `latitude`、`longitude`、米制 `radius` 和公开 `label`。可选的私人名称不会进入请求。
- 规则引擎支持 1～20 个范围，半径 50～2000 米。有效样本不超过 60 秒、水平误差不超过 150 米。明确在所有范围外返回「在外面」，边界或多个相冲突标签返回「位置待确认」。多个地点可共用同一标签。移除最后一条自动规则后，可调用 `refresh([])` 撤回。
- 默认只在内存处理地点规则。浏览器接口没有原生“从云备份和换机迁移排除某个目录”的承诺。宿主若持久化精确规则，需说明保存位置并自行验证迁移与删除行为。模块自己写入网页存储的只有共享意愿或待撤回标记。
- 断网关闭共享时要先显示“等待联网撤回”。启动或网络恢复时调用 `flushWithdrawal()`，成功后再显示“已撤回”。不把离线位置或标签加入同步队列。浏览器存储被清除会丢失待撤回标记，因此应保留一个登录后可直接撤回服务端状态的按钮（`transport.withdraw()`）。退出登录前销毁旧控制器，有网络时可按用户意愿先撤回。
- 启动网址、API、附件和通知点击都使用自己的专用入口。同一份模块可嵌入现有安卓和 iPhone PWA。地理围栏或定时健康采集应按原生能力单独接入。 [W3C 网页定位](https://www.w3.org/TR/geolocation/) · [Chrome 周期后台任务](https://developer.chrome.com/docs/capabilities/periodic-background-sync)

## iOS 原生

在 Xcode 里把 `apple/` 作为本地 Swift package 加到宿主 target，链接 `PlaceLabels`。用宿主的认证获取仅属于当前账号的设备令牌。控制器应由宿主按账号保留，退出时调用 `stop()` 再切换身份。下次使用同一账号时创建新的控制器。

```swift
import PlaceLabels
import Foundation

@MainActor
func makePlaceController(scope: String, privateEndpoint: URL,
                         tokenForThisAccount: @escaping () async throws -> String) throws -> PlaceSharingController {
    let transport = try PlaceTransport.authenticated(endpoint: privateEndpoint, token: tokenForThisAccount)
    let controller = PlaceSharingController(scope: scope, transport: transport)
    controller.start()
    return controller
}
```

使用 `PlaceSettingsView(sharing: controller)` 嵌入已有设置界面，回到前台时调用 `controller.foreground()`。文件按账号分目录，启用 Apple 文件保护并排除系统备份。只开启前台定位时需要 `NSLocationWhenInUseUsageDescription`。需要锁屏区域监听时，宿主另行配置 `NSLocationAlwaysAndWhenInUseUsageDescription` 和 `UIBackgroundModes` 中的 `location`，让用户单独开启并授予精确定位与「始终」。区域事件可能延迟。设备重启后，文件保护可能需要等首次解锁。 [Apple 区域监测](https://developer.apple.com/documentation/corelocation/monitoring-the-user-s-proximity-to-geographic-regions)

身份和地点权限是两件事。服务端可以知道账号选择公开的标签，网络入口仍可看到正常连接元数据。避免在公开文字、推送预览、请求日志、分析 SDK 或在线地图查询中重新带出私人地点。
