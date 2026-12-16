param(
  [string]$Database = "sv-pdms",
  [string]$Bucket = "sv-pdms-assets",
  [string]$Directory = (Join-Path $HOME "sv-pdms-backups")
)

$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outputDirectory = Join-Path $Directory "$Database-$stamp"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$sqlFile = Join-Path $outputDirectory "$Database.sql"

npx wrangler d1 export $Database --remote --output $sqlFile
if ($LASTEXITCODE -ne 0) {
  throw "D1 export failed. No complete backup was produced."
}

$sql = [System.IO.File]::ReadAllText($sqlFile)
$keys = [regex]::Matches($sql, 'school-logo/[0-9a-fA-F-]{36}') |
  ForEach-Object { $_.Value } | Sort-Object -Unique
$objects = @()
$index = 0
foreach ($key in $keys) {
  $fileName = "r2-$index.bin"
  $filePath = Join-Path $outputDirectory $fileName
  npx wrangler r2 object get "$Bucket/$key" --remote --file $filePath
  if ($LASTEXITCODE -ne 0) {
    throw "R2 backup failed for $key. Keep this incomplete directory separate from verified backups."
  }
  $objects += [PSCustomObject]@{ key = $key; file = $fileName }
  $index++
}

$manifest = [PSCustomObject]@{
  createdAt = (Get-Date).ToUniversalTime().ToString("o")
  database = $Database
  bucket = $Bucket
  r2Objects = $objects
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $outputDirectory "manifest.json") -Encoding UTF8
Write-Output "Backup written to $outputDirectory. Encrypt it at rest and store an off-machine copy."
