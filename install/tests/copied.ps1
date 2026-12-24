# For the tests that copy single functions out of install.ps1. A function that a test forgot was only "not recognized" where a
# copied one calls it, and what came after that was not tested. So each function of the script gets a stand-in first, which ends
# the test and says what is missing. The test then puts the copied ones and its own over these:
#   . (Join-Path $PSScriptRoot 'copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
function Not-Copied($Ast) {
    $names = $Ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name } | Sort-Object -Unique
    return (($names | ForEach-Object {
        "function $_ { [Console]::Out.WriteLine('FAIL: a copied function of install.ps1 calls $_, which this test neither copies nor replaces'); exit 1 }" }) -join "`n")
}
