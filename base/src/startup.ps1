$ErrorActionPreference = 'Stop'
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$folder = $service.GetFolder('\')
$name = $env:BASE_TASK
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$definition = $service.NewTask(0)
$definition.RegistrationInfo.Description = "Space Monkey Base: $name"
$definition.Principal.UserId = $owner
$definition.Principal.LogonType = 3 # Interactive token, no saved password.
$definition.Principal.RunLevel = 0
$definition.Settings.ExecutionTimeLimit = 'PT0S'
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$trigger = $definition.Triggers.Create(9) # Logon of this user only.
$trigger.UserId = $owner
$action = $definition.Actions.Create(0)
$action.Path = $env:BASE_BUN
$action.WorkingDirectory = Join-Path $env:BASE_ROOT 'snapshot'
$action.Arguments = '--no-install "' + (Join-Path $env:BASE_ROOT 'login.js') + '"'
if ($env:BASE_STATION) {
    $action.WorkingDirectory = $env:BASE_ROOT
    $action.Arguments = '--no-install "' + $env:BASE_MAIN + '" host ' + $env:BASE_STATION + ' --scheduled'
    $definition.Settings.RestartCount = 5
    $definition.Settings.RestartInterval = 'PT1M'
}
if ($env:BASE_MODE -eq 'validate') {
    [void]$definition.XmlText
    exit 0
}

$task = $folder.GetTasks(1) | Where-Object { $_.Name -eq $name }
if ($task) {
    function IsOwner([string]$userId) {
        if ($userId -eq $owner) { return $true }
        if (-not $userId) { return $false }
        return ([Security.Principal.NTAccount]::new($userId)).Translate([Security.Principal.SecurityIdentifier]).Value -eq $owner
    }
    $existing = $task.Definition
    $command = $existing.Actions.Item(1)
    if ($existing.RegistrationInfo.Description -ne $definition.RegistrationInfo.Description -or
        $existing.Actions.Count -ne 1 -or $command.Path -ne $action.Path -or
        $command.Arguments -ne $action.Arguments -or $command.WorkingDirectory -ne $action.WorkingDirectory -or
        -not (IsOwner $existing.Principal.UserId) -or $existing.Principal.RunLevel -ne 0 -or
        $existing.Principal.LogonType -ne 3 -or
        $existing.Triggers.Count -ne 1 -or $existing.Triggers.Item(1).Type -ne 9 -or
        -not (IsOwner $existing.Triggers.Item(1).UserId)) { exit 3 }
    if ($env:BASE_MODE -eq 'manual') { $folder.DeleteTask($name, 0) }
    elseif (-not $task.Enabled) { exit 3 }
} elseif ($env:BASE_MODE -eq 'scheduled-task') {
    # Create only. Never replace another task.
    [void]$folder.RegisterTaskDefinition($name, $definition, 2, $owner, $null, 3)
}
