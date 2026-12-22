$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (Test-Path -LiteralPath '.env') { throw 'Já existe um arquivo .env neste projeto.' }
$initCommand = Get-Command initdb.exe -ErrorAction SilentlyContinue
if ($initCommand) {
    $pgBin = Split-Path -Parent $initCommand.Source
} else {
    $installations = Join-Path $env:ProgramFiles 'PostgreSQL'
    $pgBin = Get-ChildItem -LiteralPath $installations -Directory |
        Sort-Object { try { [int]$_.Name } catch { 0 } } -Descending |
        ForEach-Object { Join-Path $_.FullName 'bin' } |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'initdb.exe') } |
        Select-Object -First 1
}
if (!$pgBin) { throw 'Não encontrei o executável initdb.exe do PostgreSQL.' }
$portProbe = [Net.Sockets.TcpClient]::new()
try {
    try { $portProbe.Connect('127.0.0.1', 5433) } catch [Net.Sockets.SocketException] {}
    if ($portProbe.Connected) { throw 'A porta 5433 já está em uso.' }
} finally {
    $portProbe.Dispose()
}

$pgRoot = Join-Path $PSScriptRoot '.postgres'
$pgData = Join-Path $pgRoot 'dados'
New-Item -ItemType Directory -Path $pgRoot -Force | Out-Null
$passwordBytes = New-Object byte[] 32
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $random.GetBytes($passwordBytes) } finally { $random.Dispose() }
$password = [BitConverter]::ToString($passwordBytes).Replace('-', '').ToLowerInvariant()
$pwFile = Join-Path $pgRoot 'initdb-password'
try {
    [IO.File]::WriteAllText($pwFile, $password)
    & (Join-Path $pgBin 'initdb.exe') -D $pgData -U sorteio_app -A scram-sha-256 --encoding=UTF8 --locale=C "--pwfile=$pwFile"
    if ($LASTEXITCODE -ne 0) { throw 'A inicialização do PostgreSQL falhou.' }
} finally {
    if (Test-Path -LiteralPath $pwFile) { Remove-Item -LiteralPath $pwFile }
}

@"

listen_addresses = '127.0.0.1'
port = 5433
max_connections = 20
shared_buffers = '32MB'
"@ | Add-Content -LiteralPath (Join-Path $pgData 'postgresql.conf') -Encoding ascii

Set-Content -LiteralPath (Join-Path $pgRoot 'pg-bin.txt') -Value $pgBin -Encoding utf8
@"
PGHOST=127.0.0.1
PGPORT=5433
PGDATABASE=postgres
PGUSER=sorteio_app
PGPASSWORD=$password
PGLIBPQ=$pgBin\libpq.dll
PORT=3000
"@ | Set-Content -LiteralPath '.env' -Encoding utf8

& (Join-Path $PSScriptRoot 'iniciar.ps1') -PrepararApenas
