# PSScriptAnalyzer settings for every .ps1 and .psm1 of the repo (npm run lint:ps, scripts/lint-ps.ps1).
@{
    Severity     = @('Error', 'Warning')
    ExcludeRules = @(
        # The scripts under scripts/ are interactive command-line tools whose job is colored console status; Write-Host
        # is the right call there. The automation module and worker never use it (their stdout is a JSON channel).
        'PSAvoidUsingWriteHost'
    )
}
