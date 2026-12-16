param(
  [Parameter(Mandatory = $true)][string]$BackupDirectory,
  [Parameter(Mandatory = $true)][string]$TargetDatabase,
  [Parameter(Mandatory = $true)][string]$TargetBucket
)

$ErrorActionPreference = "Stop"
$manifestPath = Join-Path $BackupDirectory "manifest.json"
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "Backup manifest is missing." }
$metadata = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$sqlFile = Join-Path $BackupDirectory "$($metadata.database).sql"
if (-not (Test-Path -LiteralPath $sqlFile -PathType Leaf)) { throw "D1 export is missing." }
if ($TargetDatabase -eq $metadata.database) { throw "Choose a new, empty recovery database, not the source database." }
if ($TargetBucket -eq $metadata.bucket) { throw "Choose a separate recovery bucket, not the source bucket." }
foreach ($object in $metadata.r2Objects) {
  if (-not (Test-Path -LiteralPath (Join-Path $BackupDirectory $object.file) -PathType Leaf)) {
    throw "Backup object is missing: $($object.file)"
  }
}

Write-Warning "Restore writes to the named D1 database and R2 bucket. Use a newly created, empty recovery target; never select the live database or bucket."
$confirmation = Read-Host "Type RESTORE to execute this recovery"
if ($confirmation -cne "RESTORE") {
  throw "Restore cancelled."
}

foreach ($object in $metadata.r2Objects) {
  $filePath = Join-Path $BackupDirectory $object.file
  npx wrangler r2 object put "$TargetBucket/$($object.key)" --remote --file $filePath --force
  if ($LASTEXITCODE -ne 0) {
    throw "R2 restore failed for $($object.key). Do not switch traffic to the recovery target."
  }
}

npx wrangler d1 execute $TargetDatabase --remote --file $sqlFile
if ($LASTEXITCODE -ne 0) {
  throw "D1 restore failed. Review the recovery database before retrying."
}
Write-Output "Restore command completed. Verify health and records before switching traffic."
