# bypassYouDaoADB

有道词典笔 X5 Pro（YDPX5-1）的 ADB 授权适配工具。通过本机 OTA 固件修改并重新设置 ADB 鉴权凭证，实机已验证可进入 root shell。

**原作及完整原理：[86lbs/ydpen-adb-unlock](https://github.com/86lbs/ydpen-adb-unlock)**。本项目是基于原作方法针对本机固件的实操整理，使用 Node.js 脚本处理固件及本地 OTA 服务。

## 适用环境

- YDPX5-1 / X5 Pro，已实测固件 3.4.6。
- Windows、Node.js 24、ADB 工具。仅重新获取 OTA 请求时需要 Wireshark/Npcap。
- 仅在自己的设备上进行操作，确保固件型号及校验信息完全匹配。

## 必要文件

| 文件 | 用途 |
| --- | --- |
| `scan-firmware.js` | 只读扫描原始镜像中的 ADB 鉴权脚本 |
| `prepare-firmware.js` | 生成修改固件、随机鉴权密钥和配套 OTA 元数据 |
| `ota-server.js` | 本地 OTA 元数据与固件 Range 下载服务 |
| `start-ota.cmd` | Windows 启动入口 |
| `ota-path.txt` | 本机抓包得到的 OTA 查询路径 |
| `full-package-response.json` | 官方全量包原始元数据 |
| `firmware-original.img` | 原始固件镜像，重建及恢复备份 |
| `firmware-adb.img` | 已生成的修改固件 |
| `modified-ota-response.json` | 与修改固件严格配套的 OTA 校验元数据 |
| `adb-password.txt` | 本机鉴权凭证 |

镜像、设备元数据、凭证及运行日志均由 `.gitignore` 排除。ADB 直接使用已安装的 platform-tools 即可。

公开仓库只提供源码和说明，原始镜像、修改镜像、设备元数据及鉴权凭证需由设备所有者自行准备，并始终保存在本地。脚本校验分片 MD5 与整包 MD5、SHA-256，仅修改鉴权脚本中的哈希字段。

## 操作流程

### 1. 获取原始固件

按[原作者教程](https://github.com/86lbs/ydpen-adb-unlock)让自己的词典笔连接电脑热点，抓取本机检查更新请求，保存完整请求路径到 `ota-path.txt`。

按原作方法取得匹配的全量包返回数据，完整保存为 `full-package-response.json`，下载其中 `data.version.deltaUrl` 对应的固件为 `firmware-original.img`。确认文件大小和整包、各分片校验码与元数据一致。

若已准备好上述本地文件，可以直接复用。

### 2. 扫描与生成修改固件

```powershell
node scan-firmware.js firmware-original.img
```

扫描脚本用来定位并核对 `adb_auth.sh` 的鉴权实现。本机脚本使用无结尾换行的密码 SHA-256；生成脚本自动定位并替换对应哈希字段并重算全部 OTA 校验码。

**只有确需重新生成固件时** 才运行以下命令。运行前先另存当前的修改镜像、修改元数据与鉴权凭证。

```powershell
node prepare-firmware.js
```

该脚本每次会生成新密码并改写 `firmware-adb.img`、`modified-ota-response.json` 和 `adb-password.txt`。已有设备使用当前刷入镜像对应的凭证，生成新的文件并不会更新设备上的密码，须妥善保存每组镜像对应的凭证。

### 3. 本地 OTA 与设备更新

若已经生成配套镜像，可直接启动本地服务。

```powershell
node ota-server.js
```

服务默认使用 TCP 80 提供 OTA 元数据，TCP 14514 提供固件文件。固件下载支持 HTTP Range 分片请求。

连接电脑热点，按原作方法临时将 OTA 域名解析到电脑的热点网关地址，并确保 `modified-ota-response.json` 中的两个固件 URL 与网关、端口一致。Windows 热点默认网关通常为 `192.168.137.1`。实际 OTA 查询路径读取自本机 `ota-path.txt`。

在词典笔触发检查更新，等待完整下载、校验、安装和自动重启。下载过程中可查看 Range 请求日志。刷入完成后恢复原本的 hosts/DNS 配置并停止本地 OTA 服务。

### 4. ADB 授权

设备开启 ADB 后执行：

```powershell
adb devices -l
adb shell auth
adb shell id
```

在 `auth` 提示中输入当前刷入镜像配套的鉴权密钥，成功后 `id` 应返回 `uid=0(root)`。

设备每次重启后都需要重新执行 `adb shell auth`。日常使用已修改固件的设备，无需再次生成或刷入固件。

## 原作与复用说明

方法来源为 [86lbs/ydpen-adb-unlock](https://github.com/86lbs/ydpen-adb-unlock)。保留原作署名及链接；本机的 Node.js 辅助脚本用于已验证的固件和 OTA 环境。不同型号或固件的鉴权实现、偏移及 OTA 请求格式可能变化，应先按原作核对实际设备。
