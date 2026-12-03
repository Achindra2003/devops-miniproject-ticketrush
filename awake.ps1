# Run a long command without Windows going to sleep (Lab 8 lost a 20-min run to S3 sleep).
# Usage: powershell -File awake.ps1 "node scripts/validate-platform.js > docs\evidence\05-validate.txt 2>&1"
# Closing the laptop lid still forces sleep on most machines.
param([Parameter(Mandatory)][string]$Command)
Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[W.P]::SetThreadExecutionState([uint32]"0x80000001") | Out-Null   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
try { cmd /c $Command; "exit $LASTEXITCODE" }
finally { [W.P]::SetThreadExecutionState([uint32]"0x80000000") | Out-Null }
