# The names the runtime really writes into Cinder's folder, given to the matching that install.ps1's uninstall uses.
# Reads the function and the lists from the script and looks at names only: nothing is run or deleted, so it is fine
# on any PC. runtime\test\settings_test.cmd calls it with the folders its steps wrote into.
#   powershell -NoProfile -ExecutionPolicy Bypass -File install\tests\test_uninstall_names.ps1 FOLDER...
param([Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Folders)
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$err = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\install.ps1')), [ref]$null, [ref]$err)
. (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Is-CinderName' }, $true)
. ([scriptblock]::Create($fn.Extent.Text))
$a = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$CinderData' }, $true)
. ([scriptblock]::Create($a.Extent.Text))
$fail = 0
foreach ($folder in $Folders) {
    $names = @(Get-ChildItem -LiteralPath $folder -Force | ForEach-Object { $_.Name })
    if (-not ($names -like 'settings.json.damaged-*')) { "FAIL: $folder has no copy of damaged settings"; $fail++ }
    foreach ($n in $names) { if (-not (Is-CinderName $n $CinderData)) { "FAIL: an uninstall would leave $n"; $fail++ } }
}
if ($fail) { exit 1 }
'uninstall: knows every name that was written'
