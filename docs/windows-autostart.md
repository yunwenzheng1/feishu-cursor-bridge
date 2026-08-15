# Windows 开机自启（计划任务）

本机通过 **Windows 计划任务** 在当前用户登录后自动拉起 `feishu-cursor-bridge`。适用于需要长期在线接收飞书长连接事件的场景。

| 项 | 值 |
|----|-----|
| 任务名 | `feishu-cursor-bridge` |
| 触发时机 | 当前 Windows 用户 **登录时** |
| 启动脚本 | `scripts/start-bridge.ps1` |
| 健康检查 | `http://127.0.0.1:8765/health` |
| 标准输出日志 | `data/bridge-autostart.stdout.log` |
| 标准错误日志 | `data/bridge-autostart.stderr.log` |

脚本若检测到健康检查已通过，会直接退出，避免重复启动多个进程。

## 前置条件

1. 已安装 **Node.js** ≥ 22.13（默认路径：`C:\Program Files\nodejs\node.exe`）
2. 仓库内已完成 `npm install`
3. 已配置 `.env` 与 `config.yaml`
4. PowerShell 中可执行本地脚本（注册任务时使用 `-ExecutionPolicy Bypass`）

若本机 Node 不在默认路径，请先编辑 `scripts/start-bridge.ps1` 中的 `$Node` 变量。

## 一次性注册自启

在 **PowerShell** 中执行（将 `$Root` 换成实际仓库路径）：

```powershell
$Root = "D:\项目管理\工具\feishu-cursor-bridge"
$script = Join-Path $Root "scripts\start-bridge.ps1"
$taskName = "feishu-cursor-bridge"

$action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

$principal = New-ScheduledTaskPrincipal `
  -UserId $env:USERNAME `
  -LogonType Interactive `
  -RunLevel Limited

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "Auto-start feishu-cursor-bridge on user logon" `
  -Force
```

注册成功后，任务状态应为 `Ready`。下次该用户登录 Windows 时会自动启动 bridge。

> 说明：任务绑定的是**注册时的用户**。换人使用时，请在对方账号下重新执行上述注册命令。

## 日常管理命令

以下命令可在任意 PowerShell 窗口执行。

### 查看任务状态

```powershell
Get-ScheduledTask -TaskName feishu-cursor-bridge | Format-List TaskName, State, Description
Get-ScheduledTaskInfo -TaskName feishu-cursor-bridge | Format-List LastRunTime, NextRunTime, LastTaskResult
```

### 启用 / 停用自启

```powershell
Enable-ScheduledTask -TaskName feishu-cursor-bridge
Disable-ScheduledTask -TaskName feishu-cursor-bridge
```

### 立刻手动跑一次自启脚本

不注销登录也能验证启动逻辑：

```powershell
Start-ScheduledTask -TaskName feishu-cursor-bridge
```

或直接调用脚本：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\项目管理\工具\feishu-cursor-bridge\scripts\start-bridge.ps1"
```

### 健康检查

```powershell
Invoke-RestMethod http://127.0.0.1:8765/health
# 期望：ok = True，transport = websocket（或 webhook）
```

### 查看最近日志

```powershell
Get-Content "D:\项目管理\工具\feishu-cursor-bridge\data\bridge-autostart.stdout.log" -Tail 50
Get-Content "D:\项目管理\工具\feishu-cursor-bridge\data\bridge-autostart.stderr.log" -Tail 50
```

### 查找 / 停止当前 bridge 进程

```powershell
# 按监听端口查找
Get-NetTCPConnection -LocalPort 8765 -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Get-CimInstance Win32_Process -Filter "ProcessId=$_" } |
  Select-Object ProcessId, CommandLine

# 停止（将 <PID> 换成上面查到的进程号）
Stop-Process -Id <PID> -Force
```

### 取消自启（删除计划任务）

```powershell
Unregister-ScheduledTask -TaskName feishu-cursor-bridge -Confirm:$false
```

## 推广给其他人时的检查清单

- [ ] 对方机器已安装 Node.js，且路径与 `start-bridge.ps1` 中 `$Node` 一致
- [ ] 已克隆/拷贝本仓库，并完成 `npm install`、`.env`、`config.yaml`
- [ ] 用对方 Windows 账号执行「一次性注册自启」
- [ ] `Start-ScheduledTask` 后健康检查返回 `ok: true`
- [ ] 飞书开放平台事件订阅方式与 `config.yaml` 的 `transport` 一致（长连接 / Webhook）
- [ ] 对方账号已加入 `whitelist`，可在目标群聊 @ 机器人验收

## 常见问题

**登录后没有起来？**

1. `Get-ScheduledTask` 确认任务存在且为 `Ready`（不是 `Disabled`）
2. 查看 `data/bridge-autostart.stderr.log`
3. 确认 `.env` / `config.yaml` 路径正确，且 `npm install` 已完成
4. 手动执行 `Start-ScheduledTask` 复现

**端口已被占用？**

脚本会先做健康检查：若 `8765` 上已是本服务且 `ok`，会跳过启动。若被其他程序占用，需先释放端口或修改 `config.yaml` 中 `feishu.httpPort`（并同步改脚本里的 `$HealthUrl`）。

**需要管理员权限吗？**

不需要。任务以当前用户 `Interactive` + `Limited` 运行即可。
