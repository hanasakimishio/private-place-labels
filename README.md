# Private Place Labels · 只分享地点标签

把地点共享接到你现有的 App、网站或 PWA。用户可以手动分享「在看展」，也可以在设备上匹配自己设定的地点范围。服务端只接收公开标签和一次性票据，按已登录账号存放最新状态。AI 可以通过只读权限查看该账号当前分享的文字。

本仓库提供可直接导入的 JavaScript 模块、可嵌入的 iOS SwiftUI 编辑器和服务端处理函数。其余隐私措施放在 [开发者模板](templates/README.md)。宿主应用继续管理界面、账号、私有入口和权限。

| 目录 | 接入内容 |
| --- | --- |
| [src](src/) | 安卓、iPhone 主屏幕 PWA 和普通网页共用的手动共享、前台定位匹配、撤回重试 |
| [apple](apple/) | 原生 iOS 地点规则、编辑器、精确定位和可选的锁屏区域监听。可加入现有 Xcode 项目 |
| [server](server/) | Node.js 24+ 与 SQLite 参考实现。每个账号只占一行，所有读取走现有授权 |
| [templates](templates/README.md) | 专用入口、日志与 AI 读取范围、VPS 统一时间、媒体分享副本、健康摘要与通知 |
| [test](test/) | 合成地点、跨账号隔离、过期、断网撤回、浏览器集成与隐私模板验收 |

## 嵌入网页

把 `src` 中两个模块一起放进现有项目。`scope` 由宿主登录系统为当前账号提供，是跨页面稳定的随机标识。它不授予访问权限，服务端仍须验证实际会话。以下方法可分别绑定现有界面的开启、发送、关闭按钮。

```js
import { createWebTransport, PlaceSharing } from './src/browser.mjs';

export function bindPlaceSharing(scope) {
  const transport = createWebTransport('/place-labels', scope);
  const sharing = new PlaceSharing({ scope, transport });
  const retryWithdrawal = () => sharing.flushWithdrawal().catch(() => {
    // Keep the pending marker. The host can show “等待联网撤回”.
  });
  window.addEventListener('online', retryWithdrawal);
  retryWithdrawal();
  return {
    enable: () => sharing.enable(),
    shareExhibition: () => sharing.shareManual('在看展'),
    refreshHere: localRules => sharing.refresh(localRules),
    disable: () => sharing.disable(),
    read: () => transport.read(),
    logout() {
      window.removeEventListener('online', retryWithdrawal);
      sharing.dispose();
    }
  };
}
```

用户应先主动开启共享。手动发标签无需定位权限。自动匹配使用 HTTPS 和浏览器定位授权，页面需在前台可见。坐标、半径、误差、本地时钟、私人地点名都留在设备上。公开标签本身也可能透露地点，请用愿意给读者看的文字。

## 接上自己的服务端

```js
import { DatabaseSync } from 'node:sqlite';
import { createPlaceHandler } from './server/handler.mjs';

export function mountPlaceLabels({ databasePath, publicOrigin, authenticate }) {
  const db = new DatabaseSync(databasePath);
  return createPlaceHandler({ db, origin: publicOrigin, authenticate });
}
```

把返回的 Fetch 处理函数挂在同一个 HTTPS 入口的 `/place-labels` 和 `/place-labels/ticket`。数据库放在宿主的私有数据目录。`authenticate` 通过宿主已有的会话或令牌找出数据所属账号，并核对实际读写权限。详见 [认证、接口、客户端生命周期与平台接入](docs/integration.md)。

## 运行验证

```sh
node --test test/*.test.mjs
swift test --package-path apple
```

第一条使用 Node.js 24+ 的内建 SQLite，无需安装依赖。第二条在装有 Xcode 的 Mac 上测试原生匹配和账号目录。iOS 界面与区域监听需要 iOS SDK。浏览器测试和视频模板的独立测试见[验收方法](docs/verification.md)。

[MIT 许可证](LICENSE)。媒体模板可选用的 Mediabunny 由其作者按 MPL-2.0 提供。
