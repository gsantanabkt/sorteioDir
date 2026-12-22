param([switch]$PrepararApenas)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (!(Test-Path -LiteralPath '.env')) {
    throw 'Configure o arquivo .env usando .env.example ou execute preparar-postgres-local.ps1.'
}

if ($PrepararApenas) { py -u server.py --migrate }
else { py -u server.py }
exit $LASTEXITCODE
