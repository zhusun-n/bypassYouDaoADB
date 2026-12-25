# bypassYouDaoADB

有道词典笔 X5 Pro（YDPX5-1）的 ADB 授权适配工具。通过本地 OTA 修改固件中的 ADB 鉴权哈希，生成设备所有者自己的鉴权密钥，实机已验证可进入 root shell。

**原作：[86lbs/ydpen-adb-unlock](https://github.com/86lbs/ydpen-adb-unlock)。** 本项目基于原作方法整理 X5 Pro 的操作流程，并提供独立的 Node.js 固件处理脚本和本地 OTA 服务。

## 一、适用环境与准备

- 有道词典笔 X5 Pro（YDPX5-1），已实测固件 3.4.6。其他型号与固件需重新确认鉴权脚本和 OTA 机制是否一致。
- Windows 电脑，支持移动热点，使用 PowerShell 7 执行以下命令。
- Node.js 24（脚本使用 Node.js 内置模块，无需安装 npm 依赖）。
- Android SDK Platform-Tools（ADB），将其加入 PATH。
- Wireshark / Npcap，仅在获取自己设备的 OTA 请求时需要。
- 确保设备电量充足、网络稳定、原始全量包与设备型号相符，并准备足够磁盘空间保存原始及修改后的两份固件。

这些操作用于有权管理的设备。刷机前应保留原始固件及其校验元数据。

获取项目并检查环境：

```powershell
git clone https://github.com/zhusun2024/bypassYouDaoADB.git
cd bypassYouDaoADB

node --version
adb version
```

### 文件说明

| 文件 | 用途 |
| --- | --- |
| `scan-firmware.js` | 只读扫描原始镜像中的 ADB 鉴权脚本 |
| `prepare-firmware.js` | 自动定位并修改鉴权哈希，生成随机密钥和 OTA 元数据 |
| `ota-server.js` | 本地 OTA API 和 Range 固件下载服务 |
| `start-ota.cmd` | Windows 快速启动入口 |
| `ota-path.txt` | 自己设备的 OTA 请求路径 |
| `original-request.json` | 临时保存自己设备的原始 OTA 请求体 |
| `full-package-request.json` | 临时保存用于获取全量包的请求体 |
| `full-package-response.json` | 官方全量包返回的完整 JSON |
| `firmware-original.img` | 下载的原始全量固件，同时作为备份 |
| `firmware-adb.img` | 生成的修改固件 |
| `modified-ota-response.json` | 与修改固件配套的 OTA 元数据 |
| `adb-password.txt` | 生成的个人鉴权密钥 |
| `logs/` | 运行时自动生成的本地日志 |

表中从 `ota-path.txt` 开始的本地输入、输出及日志均由设备所有者自行准备，相关文件名已由 `.gitignore` 排除。公开仓库提供源码和说明。

若已拥有一组经过校验、与设备匹配的原始镜像和元数据，可以跳过步骤 1～3；若已有配套的修改镜像、修改元数据及鉴权密钥，可以直接从步骤 5 开始。

## 二、完整操作步骤

### 1. 抓取自己的 OTA 检查请求

1. 在 Windows 设置中开启移动热点，让词典笔连接该热点并确保能够正常访问网络。
2. 打开 Wireshark，选择与电脑热点对应的网络接口开始抓包。
3. 在词典笔的设置界面触发一次检查更新。
4. 使用 Wireshark 显示过滤器查找 OTA 域名解析与 HTTP 请求：

   ```text
   dns.qry.name == "iotapi.abupdate.com"
   ```

   ```text
   http.request.method == "POST" && http.request.uri contains "/ota/checkVersion"
   ```

5. 选中对应的 POST 请求，使用 HTTP/TCP 流查看请求内容，记录请求 URI、请求头和 JSON 请求体。

在本机项目目录创建 `ota-path.txt`，写入抓到的完整 **pathname**。示意如下，尖括号内容须使用自己设备的真实请求路径，文件中不需要域名、查询串或 URL scheme。

```text
/product/<product-id>/<captured-path-component>/ota/checkVersion
```

将同一请求的原始 JSON 请求体保存为 `original-request.json`。它可能包含 `timestamp`、`sign`、`mid`、`productId`、`version`、`networkType` 等字段，保持实际捕获的字段与值；这些会话数据只在本机使用。

如果响应状态为 `2101` 或显示无可用更新，说明目前待检查版本没有可用更新。旧版实测 OTA 接口采用明文 HTTP。若设备使用了加密或不同格式的接口，需按[原作](https://github.com/86lbs/ydpen-adb-unlock)核对实际流程。

### 2. 取得全量固件元数据

原作方法针对经过验证的 OTA 接口，通过修改查询请求中的版本字段探测全量包。保留自己刚捕获的会话字段，仅调整 `version`。

在 PowerShell 7 中：

```powershell
$otaPath = (Get-Content .\ota-path.txt -Raw).Trim()
$request = Get-Content .\original-request.json -Raw | ConvertFrom-Json -AsHashtable

# 此处为测试用探测版本，请按原作与实际 OTA 返回判断。
$request.version = "99.99.90"

$request | ConvertTo-Json -Depth 100 |
    Set-Content .\full-package-request.json -Encoding utf8NoBOM

$apiUrl = "http://iotapi.abupdate.com" + $otaPath

curl.exe --fail --show-error `
    -H "Content-Type: application/json" `
    --data-binary "@full-package-request.json" `
    $apiUrl `
    -o full-package-response.json
```

如实际抓到的接口要求其他请求头，应按自己设备的原始请求补充。不要复用另一设备的签名、时间戳或标识字段。

核对响应是否包含完整版本对象：

```powershell
$meta = Get-Content .\full-package-response.json -Raw | ConvertFrom-Json
if ($meta.status -ne 1000 -or !$meta.data.version) {
    throw "未取得有效的全量固件元数据，请重新核对请求。"
}

$v = $meta.data.version
$v | Select-Object versionName,fileSize,md5sum,sha
```

`data.version` 必须保留实际返回的完整字段。

| 字段 | 用途 |
| --- | --- |
| `deltaUrl`、`bakUrl` | 固件下载地址 |
| `fileSize` | 完整镜像大小 |
| `md5sum` | 整包 MD5 |
| `sha` | 整包 SHA-256 |
| `segmentMd5` | JSON 字符串形式的分片起止位置与 MD5 |

完整保存原始响应文件 `full-package-response.json`。脚本还依赖响应中的其余原始字段，因此应保存整个响应而非手动裁剪字段。

### 3. 下载并校验原始全量固件

使用刚取得的元数据下载匹配镜像。

```powershell
$meta = Get-Content .\full-package-response.json -Raw | ConvertFrom-Json
$v = $meta.data.version

if (!$v.deltaUrl -or !$v.fileSize -or !$v.md5sum -or !$v.sha) {
    throw "固件元数据不完整。"
}

curl.exe --fail --location --show-error $v.deltaUrl -o firmware-original.img
if ($LASTEXITCODE -ne 0) { throw "固件下载失败。" }
```

下载后检查镜像大小、整包 MD5 与 SHA-256：

```powershell
$size = (Get-Item .\firmware-original.img).Length
$md5 = (Get-FileHash .\firmware-original.img -Algorithm MD5).Hash
$sha = (Get-FileHash .\firmware-original.img -Algorithm SHA256).Hash

if ($size -ne [int64]$v.fileSize -or
    $md5 -ne $v.md5sum -or
    $sha -ne $v.sha) {
    throw "原始固件校验失败，请重新下载匹配的全量镜像。"
}

"原始镜像大小、MD5 与 SHA-256 校验通过"
```

如需查看分片数量：

```powershell
$segments = $v.segmentMd5 | ConvertFrom-Json
$segments.Length
```

保留完整的原始镜像和原始元数据。生成脚本还会逐个核对所有原始分片的 MD5。

### 4. 定位鉴权脚本并生成修改固件

先使用只读扫描工具：

```powershell
node scan-firmware.js firmware-original.img
```

确认扫描结果存在 `adb_auth.sh` 及其 SHA-256 鉴权逻辑。适用固件中的鉴权脚本读取输入密码，用无结尾换行的密码字节计算 SHA-256，并与脚本中的 64 位十六进制哈希值比较。

本项目生成脚本自动搜索该鉴权结构，核对唯一匹配位置，按原镜像长度替换哈希字段。

**如果此前已生成并刷入一组修改固件，请先备份那组镜像、修改元数据和密码文件。** 每次运行生成脚本都会产生新的随机鉴权密钥，并覆盖已有输出文件。

仅在确需生成或重建镜像时执行：

```powershell
node prepare-firmware.js
```

程序会生成：

- `firmware-adb.img` —— 修改后的固件镜像。
- `modified-ota-response.json` —— 含新下载 URL、整包摘要和全部分片摘要的配套元数据。
- `adb-password.txt` —— 当前修改镜像对应的随机鉴权密码。

终端应显示 `originalIntegrityVerified: true`、校验的分片数量及修改后的摘要。若出现校验错误、未找到鉴权字段或匹配多个字段，应停止使用该生成结果并核对原始镜像。

可以核对修改镜像与配套元数据的整包摘要：

```powershell
$modified = (Get-Content .\modified-ota-response.json -Raw | ConvertFrom-Json).data.version

if ((Get-Item .\firmware-adb.img).Length -ne [int64]$modified.fileSize -or
    (Get-FileHash .\firmware-adb.img -Algorithm MD5).Hash -ne $modified.md5sum -or
    (Get-FileHash .\firmware-adb.img -Algorithm SHA256).Hash -ne $modified.sha) {
    throw "修改固件与配套元数据不匹配。"
}
"修改镜像校验通过"
```

保存新密码于本机。切勿上传密码文件、修改固件、原始固件或设备会话信息。设备尚未刷入新镜像时，仍使用当前已安装固件对应的原密码。

### 5. 配置并启动本地 OTA 服务

#### 确认热点地址与固件 URL

打开电脑移动热点，在 PowerShell 中查看热点网卡的 IPv4 地址：

```powershell
Get-NetIPAddress -AddressFamily IPv4 |
    Select-Object InterfaceAlias,IPAddress
```

使用词典笔所在热点的网关地址作为 `$gateway`。Windows 移动热点常见默认值为 `192.168.137.1`；以自己电脑的实际地址为准。

脚本默认将 HTTP OTA API 设置在 TCP 80，将固件下载设置在 TCP 14514。若热点地址与生成时的默认值不同，应同步更新配套元数据中的两个固件 URL。

```powershell
$gateway = "192.168.137.1"  # 示例，替换成实际热点网关地址
$port = 14514

$env:OTA_HOST = $gateway
$env:OTA_FW_PORT = "$port"

$firmwareUrl = "http://{0}:{1}/firmware-adb.img" -f $gateway, $port
$metadata = Get-Content .\modified-ota-response.json -Raw | ConvertFrom-Json
$metadata.data.version.deltaUrl = $firmwareUrl
$metadata.data.version.bakUrl = $firmwareUrl

$metadata | ConvertTo-Json -Depth 100 |
    Set-Content .\modified-ota-response.json -Encoding utf8NoBOM
```

仅调整 URL，不要修改与实际文件配套的文件大小及摘要。如果设备的 OTA 请求使用了默认 HTTP 端口 80，则服务应监听 80 端口。

#### 启动服务并检查

确保 80 和 14514 端口未被其他进程占用，运行：

```powershell
node ota-server.js
```

也可执行 `start-ota.cmd`。脚本需要项目根目录的 `firmware-adb.img`、`modified-ota-response.json` 和 `ota-path.txt`。查询路径从本机 `ota-path.txt` 读取，也可以用环境变量 `OTA_PATH` 指定。

服务行为：

| 端口 | 用途 |
| --- | --- |
| 80 | 返回配套 OTA JSON；为更新后再次注册提供本地兼容响应 |
| 14514 | 提供 `firmware-adb.img` 的 GET / HEAD 请求及单 Range 下载 |

出现 `READY` 日志后，在另一个 PowerShell 窗口检查文件服务。使用自己的热点 IP：

```powershell
$firmwareUrl = "http://192.168.137.1:14514/firmware-adb.img"
curl.exe -I -H "Range: bytes=0-1023" $firmwareUrl
```

预期返回 HTTP 206，并包含正确的 `Content-Range` 和 `Content-Length: 1024`。

Windows 防火墙应允许热点下设备访问上述两个本地 TCP 端口。保持测试网络仅供自己的设备连接。

### 6. 临时设置本地 OTA 域名解析

以管理员权限打开记事本，编辑 Windows hosts 文件。

```powershell
notepad "$env:SystemRoot\System32\drivers\etc\hosts"
```

临时追加一条映射，将 OTA 域名指向电脑热点的实际网关 IP。例如：

```text
192.168.137.1 iotapi.abupdate.com
```

保存并刷新 DNS：

```powershell
ipconfig /flushdns
```

本方法依赖当前热点 DNS 代理向词典笔返回本机地址。在 Wireshark 中核对设备的 DNS 和 HTTP 请求，确认 OTA 查询到达本地 80 端口。若设备使用不同 DNS 路径或加密 OTA，请根据原作适用条件排查。

### 7. 触发更新并等待安装

1. 保持电脑热点、本地 OTA API 和固件下载服务持续运行。
2. 在词典笔上进入系统更新界面并触发检查更新。
3. 确认终端显示设备请求 OTA 元数据，随后显示固件 Range 下载请求。
4. 等待所有分片下载完成、设备校验整包并自动安装、重启。下载和安装期间保持电量及网络稳定。

服务运行日志保存在 `logs/`：

| 文件 | 作用 |
| --- | --- |
| `ota-server.log` | OTA API、固件请求及服务状态 |
| `firmware-requests.jsonl` | Range 位置、206/416 状态及发送字节数 |
| `api-requests.jsonl`、`captured/` | 本地请求诊断数据 |

如果设备反复请求同一分片，应先核对修改镜像、元数据的分片位置和 MD5 是否来自同一组生成结果，以及实际下载 URL 是否与热点地址对应。

设备完成安装后，停止本地 OTA 服务（终端按 Ctrl+C），从 hosts 移除刚添加的 OTA 域名映射，再执行 `ipconfig /flushdns` 恢复正常的网络环境。

### 8. ADB 授权及 root 确认

设备重启后使用 USB 连接电脑，并开启设备的 ADB 功能。部分固件可在设置中的法律监管相关页面按原作说明开启。

在 PowerShell 中：

```powershell
adb devices -l
adb shell auth
adb shell id
```

在 `adb shell auth` 的密码提示中输入自己当前刷入镜像配套的鉴权密钥。成功后应显示 `success.`，随后 `adb shell id` 返回：

```text
uid=0(root) gid=0(root)
```

进入交互式 shell：

```powershell
adb shell
```

鉴权状态保存在设备的临时文件系统中。**每次设备重启后需要重新执行 `adb shell auth`**，使用当前刷入镜像配套的密钥。日常 ADB 使用只需完成本步骤，无需再次修改固件或启动 OTA 服务。

## 三、排障速查

| 现象 | 检查方法 |
| --- | --- |
| 未抓到 OTA 请求 | 检查热点网卡选择、设备联网和原作要求的更新触发方式 |
| 官方返回无更新 | 检查原始会话字段是否有效，以及探测版本与实际 OTA 接口是否匹配 |
| 固件下载不完整 | 检查下载 URL、网络连接、文件大小及摘要 |
| 找不到鉴权字段或找到多个 | 当前镜像可能不是已适配结构，检查扫描结果，勿使用其他型号的固定偏移 |
| 修改镜像摘要不一致 | 修正镜像与元数据的文件配对，核对整包和分片校验 |
| OTA API 无请求 | 检查 hosts/DNS、热点网关、TCP 80、防火墙和 `ota-path.txt` |
| Range 下载失败或重复 | 检查 14514 端口、固件 URL、文件大小、分片 MD5 |
| ADB 无设备 | 检查 USB、设备 ADB 开关、`adb devices -l` |
| ADB 密钥错误 | 确认密码对应设备当前刷入的镜像，避免把刚重新生成的密钥用于旧镜像 |
| 重启后 root 失效 | 再执行 `adb shell auth`；系统升级后需重新确认固件与鉴权机制 |

## 四、隐私与原作

固件、请求体、签名、捕获路径、设备标识、生成的密码及运行日志只在设备所有者自己的电脑上保存。仓库 `.gitignore` 已排除对应文件，分享源码或问题报告时仍应检查其中的个人数据。

原作及方法来源：[86lbs/ydpen-adb-unlock](https://github.com/86lbs/ydpen-adb-unlock)。感谢原作者提供思路，本项目是在已验证固件上进行的 Node.js 辅助实现和详细操作整理。
